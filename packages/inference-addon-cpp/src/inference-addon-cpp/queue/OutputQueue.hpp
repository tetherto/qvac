#pragma once

#include <any>
#include <cstdint>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "../Logger.hpp"
#include "../ModelInterfaces.hpp"
#include "../Utils.hpp"
#include "../job/JobId.hpp"
#include "OutputCallbackInterface.hpp"

namespace qvac_lib_inference_addon_cpp {

namespace Output {
struct LogMsg : std::string {
  using std::string::string;
};
struct Error : std::string {
  using std::string::string;
  Error(const std::exception& e) : std::string(e.what()) {}
};
} // namespace Output

class OutputQueue {
  std::mutex mtx_;
  /// Each entry carries the originating JobId so consumers can correlate
  /// events.
  std::vector<std::pair<JobId, std::any>> outputQueue_;
  bool retired_ = false;

  const model::IModel& model_;
  /// Non-null when the model reports per-job observed stats; discovered from
  /// the model itself so no construction site changes.
  const model::IModelJobStats* const jobStats_;
  OutputCallBackInterface& outputCallback_;

  void queueOutput(std::any&& output, JobId id) {
    std::scoped_lock lk{mtx_};
    if (retired_) {
      return;
    }
    outputQueue_.emplace_back(id, std::move(output));
    outputCallback_.notify();
  }

public:
  explicit OutputQueue(
      OutputCallBackInterface& outputCallback, const model::IModel& model)
      : model_(model),
        jobStats_(dynamic_cast<const model::IModelJobStats*>(&model)),
        outputCallback_(outputCallback) {}

  ~OutputQueue() = default;

  /// Environment shutdown abandons output, including entries produced later.
  /// Call without holding the callback's state mutex: queueOutput notifies
  /// the callback while holding this queue's mutex.
  void retire() {
    std::scoped_lock lk{mtx_};
    retired_ = true;
    outputQueue_.clear();
  }

  bool empty() {
    std::scoped_lock lk{mtx_};
    return outputQueue_.empty();
  }

  /// @brief Atomically drains and returns all pending tagged entries.
  std::vector<std::pair<JobId, std::any>> clear() {
    std::scoped_lock lk{mtx_};
    auto result = std::move(outputQueue_);
    outputQueue_ = {};
    return result;
  }

  /// Terminal event for a completed job. @p id routes the event. A tagged job
  /// on a model implementing IModelJobStats gets its own snapshot as the
  /// payload (empty answer -> generic snapshot, the model's way of saying this
  /// job has no per-job figures). A tagged job on a model WITHOUT the
  /// interface falls back to the generic whole-model runtimeStats() snapshot
  /// with a warning. Untagged (kNoJobId) jobs use the generic snapshot by
  /// default, silently.
  void queueJobEnded(JobId id = kNoJobId) {
    if (id != kNoJobId) {
      if (jobStats_ != nullptr) {
        RuntimeStats jobStats = jobStats_->consumeJobStats(id);
        if (!jobStats.empty()) {
          queueOutput(std::move(jobStats), id);
          return;
        }
      } else {
        QLOG(
            logger::Priority::WARNING,
            "Model has no per-job stats (IModelJobStats); using the "
            "whole-model snapshot for a tagged job");
      }
    }
    queueOutput(model_.runtimeStats(), id);
  }

  void queueResult(std::any&& output, JobId id = kNoJobId) {
    QLOG_DEBUG(
        std::string("[OutputQueue] queueResult called with type: ") +
        output.type().name());
    queueOutput(std::move(output), id);
  }

  /// Terminal event for a job that ended in error (worker throw, queued
  /// cancellation, or teardown). A tagged job's take-once per-job stats entry
  /// (IModelJobStats::consumeJobStats) must not outlive this event — it is
  /// the only terminal event on the error path, so it is where the entry is
  /// reclaimed; ids are never reissued, so an entry left unconsumed here
  /// could never be reclaimed and would leak.
  void queueException(const std::exception& exception, JobId id = kNoJobId) {
    if (id != kNoJobId && jobStats_ != nullptr) {
      static_cast<void>(jobStats_->consumeJobStats(id));
    }
    queueOutput(Output::Error{exception}, id);
  }
};
} // namespace qvac_lib_inference_addon_cpp
