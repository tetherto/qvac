# inference-addon-cpp Architecture Documentation

**Version:** 1.4.0
**Technology Stack:** C++20, CMake, vcpkg, Bare Runtime  
**Package Type:** Header-only C++ library

---

## Table of Contents

- [1. Overview](#1-overview)
  - [Purpose](#purpose)
  - [Key Features](#key-features)
  - [Target Platforms](#target-platforms)
  - [Key Dependencies](#key-dependencies)
  - [Ecosystem Position](#ecosystem-position)
  - [Known Consumers](#known-consumers)
- [2. Core Architecture](#2-core-architecture)
  - [Public API](#public-api)
  - [Internal Architecture](#internal-architecture)
  - [Core Components](#core-components)
  - [Bare Runtime Integration](#bare-runtime-integration)
- [3. Architecture Decisions](#3-architecture-decisions)
  - [Decision 1: Type Erasure via std::any](#decision-1-type-erasure-via-stdany)
  - [Decision 2: Dedicated Processing Thread](#decision-2-dedicated-processing-thread)
  - [Decision 3: Streaming Weight Loading](#decision-3-streaming-weight-loading)
  - [Decision 4: Why Bare Runtime](#decision-4-why-bare-runtime)
  - [Decision 5: Pluggable Job Scheduler Strategy](#decision-5-pluggable-job-scheduler-strategy)
  - [Decision 6: Output Events via Callbacks](#decision-6-output-events-via-callbacks)
  - [Decision 7: Multiple Optional Interfaces](#decision-7-multiple-optional-interfaces)
  - [Decision 8: Output Handlers Pattern](#decision-8-output-handlers-pattern)
- [4. Technical Debt](#4-technical-debt)

---

## 1. Overview

`inference-addon-cpp` is a header-only C++ library that provides common abstractions and infrastructure for building high-performance inference addons on the Bare runtime. This library serves as the foundational framework for QVAC inference addons, handling the complexity of JavaScript-C++ bridging, asynchronous job processing, model lifecycle management, and streaming model weight loading.

### Purpose

This library enables developers to build native inference addons by implementing the `model::IModel` interface with a `process(const std::any& input)` method and registering output handlers. The framework transparently manages: job execution, JavaScript callbacks, event loop integration, multi-threading, and memory management. Jobs are submitted from JavaScript without blocking the calling thread; output is always delivered asynchronously via callback.

### Key Features

- **Simple addon framework** with `process(std::any)` interface for model implementations
- **Pluggable job scheduler** — single job by default, opt-in multi-job continuous batching — with per-job cancellation support
- **Streaming weight loader** for efficient loading of large model files (including sharded GGUF models)
- **JavaScript-C++ bridge** with comprehensive type marshalling and error handling
- **Output handlers** for flexible output type conversion
- **Thread-safe logging** infrastructure with optional JavaScript callback integration

### Target Platforms

This library targets the same platforms as Bare runtime:

| Platform | Architectures | Status |
|----------|---------------|--------|
| macOS | arm64, x64 | ✅ Supported |
| Linux | arm64, x64 | ✅ Supported |
| Windows | arm64, x64 | ✅ Supported |
| iOS | arm64 | ✅ Supported |
| Android | arm, arm64, ia32, x64 | ✅ Supported |

Platform-specific details are handled by Bare runtime and libuv.

### Key Dependencies

**Build-time:**
- C++20 compiler (GCC 11+, Clang 14+, MSVC 2022+)
- CMake 3.25+
- vcpkg package manager
- lint-cpp 1.4.4+ (code quality)

**Runtime:**
- Bare runtime (any version with native addon API support)
- Platform-specific: pthread, libuv (provided by Bare)

**Test-time:**
- Google Test (gtest) - optional, only when building tests

### Ecosystem Position

This library sits between the Bare runtime and specific inference addons. Communication between JavaScript and native code is mediated by Bare runtime's native addon API.

```mermaid
graph TB
    subgraph "JavaScript Runtime Environment"
        APP[JavaScript Application]
        BARE[Bare Runtime]
        LIBUV[libuv Event Loop]
        JSENGINE[JavaScript Engine]
        
        APP <--> BARE
        BARE --> LIBUV
        BARE --> JSENGINE
    end
    
    subgraph "Bridging Layer"
        ADDON_CPP[inference-addon-cpp]
    end
    
    subgraph "Inference Addons"
        LLAMA["@qvac/llm-llamacpp"]
        WHISPER["@qvac/transcription-whispercpp"]
        NMT["@qvac/translation-nmtcpp"]
        TTS["@qvac/tts-ggml"]
        EMBED["@qvac/embed-llamacpp"]
        OCR["@qvac/ocr-ggml"]
    end
    
    subgraph "Native Compute"
        CPU_GPU[CPU/GPU Inference Backends]
    end
    
    BARE <--> ADDON_CPP
    
    ADDON_CPP --> LLAMA
    ADDON_CPP --> WHISPER
    ADDON_CPP --> NMT
    ADDON_CPP --> TTS
    ADDON_CPP --> EMBED
    ADDON_CPP --> OCR
    
    LLAMA --> CPU_GPU
    WHISPER --> CPU_GPU
    NMT --> CPU_GPU
    TTS --> CPU_GPU
    EMBED --> CPU_GPU
    OCR --> CPU_GPU
    
    style ADDON_CPP fill:#e1f5ff
    style BARE fill:#ffe1e1
    style CPU_GPU fill:#ffe1cc
```

<details>
<summary>📊 LLM-Friendly: Ecosystem Diagram as Table</summary>

| Layer | Component | Role |
|-------|-----------|------|
| Application | JavaScript Application | User code consuming inference |
| Runtime | Bare Runtime | JavaScript engine + native addon host |
| Runtime | libuv Event Loop | Async I/O and threading |
| Runtime | JavaScript Engine | JavaScript execution |
| Bridging | inference-addon-cpp | JavaScript bridging and addon orchestration framework (this library) |
| Addons | @qvac/llm-llamacpp | LLM inference using llama.cpp |
| Addons | @qvac/transcription-whispercpp | Speech-to-text using Whisper |
| Addons | @qvac/translation-nmtcpp | Neural machine translation |
| Addons | @qvac/tts-ggml | Text-to-speech using GGML |
| Addons | @qvac/embed-llamacpp | Text embeddings using llama.cpp |
| Addons | @qvac/ocr-ggml | OCR using GGML |
| Backend | CPU/GPU Inference Backends | Native ML computation |

**Data Flow:** Application → Bare → addon-cpp → Specific Addon → CPU/GPU Backend

</details>

### Known Consumers

Production addons built on this library:
- **@qvac/llm-llamacpp** - LLM inference using llama.cpp
- **@qvac/transcription-whispercpp** - Speech-to-text using Whisper
- **@qvac/translation-nmtcpp** - Neural machine translation
- **@qvac/tts-ggml** - Text-to-speech using GGML
- **@qvac/embed-llamacpp** - Text embeddings using llama.cpp
- **@qvac/ocr-ggml** - OCR using GGML and OpenCV

---

## 2. Core Architecture

### Public API

The library exposes the following main entry points for addon developers:

#### Core Components

1. **`AddonCpp` Class** - The main C++ framework class
2. **`AddonJs` Class** - JavaScript-aware wrapper around AddonCpp
3. **`model::IModel` Interface** - Virtual interface that models must implement with `process(const std::any& input)`
4. **Optional Model Interfaces:**
   - `IModelAsyncLoad` - Asynchronous weight loading
   - `IModelCancel` - Job cancellation support
   - `IModelMultiprocessor` - Concurrent processing, required to be admitted by `MultiJobScheduler`
   - `IModelCancelById` - Per-job cancellation under `MultiJobScheduler`
   - `IModelJobStats` - Per-job observed stats (TTFT/TPS/token counts) on tagged `jobEnded`
5. **`OutputHandlerInterface<T>`** - Virtual interface for handling different output types

#### API Structure

```mermaid
classDiagram
    class IModel {
        <<interface>>
        +getName() string
        +process(const std::any& input) std::any
        +runtimeStats() RuntimeStats
    }
    
    class IModelAsyncLoad {
        <<interface>>
        +waitForLoadInitialization() void
        +setWeightsForFile(filename, streambuf) void
    }
    
    class IModelCancel {
        <<interface>>
        +cancel() const
    }
    
    class OutputHandlerInterface {
        <<interface>>
        +canHandle(any) bool
        +handleOutput(any) T
    }
    
    class AddonCpp {
        +AddonCpp(outputCallback, model, scheduler)
        +activate() void
        +runJob(std::any input) optional~JobId~
        +runExclusiveJob(std::any input) optional~JobId~
        +cancelJob(JobId id) void
        +cancelAllJobs() void
        +liveJobIds() vector~JobId~
        +cancelJobs(ids) void
        +activeJobs() size_t
        +model IModel&
    }
    
    class AddonJs {
        +AddonJs(env, outputCallback, model)
        +loadWeights(env, weightsData) void
        +runJob(input) js_value_t*
        +cancelJob(optional id) js_value_t*
    }
    
    class IJobScheduler {
        <<interface>>
        +start(outputQueue) void
        +runJob(std::any input) optional~JobId~
        +runExclusiveJob(std::any input) optional~JobId~
        +cancel(JobId id) void
        +cancelAll() void
        +liveJobIds() vector~JobId~
        +cancelJobs(ids) void
        +activeJobs() size_t
    }
    
    class SingleJobScheduler {
        +SingleJobScheduler(model, modelCancel)
        +start(outputQueue) void
        +runJob(std::any input) optional~JobId~
        +cancel(JobId id) void
    }
    
    class MultiJobScheduler {
        +MultiJobScheduler(multiprocessor, maxConcurrency, cancel, cancelById, queueCapacity)
        +start(outputQueue) void
        +runJob(std::any input) optional~JobId~
        +runExclusiveJob(std::any input) optional~JobId~
        +cancel(JobId id) void
    }
    
    IModel <|.. ConcreteModel : implements
    IModelAsyncLoad <|.. ConcreteModel : optional
    IModelCancel <|.. ConcreteModel : optional
    
    OutputHandlerInterface <|.. CppContainerOutputHandler : implements
    OutputHandlerInterface <|.. JsStringOutputHandler : implements
    
    IJobScheduler <|.. SingleJobScheduler : implements
    IJobScheduler <|.. MultiJobScheduler : implements
    
    AddonCpp o-- IModel : uses
    AddonCpp o-- IJobScheduler : uses (single-job default, or caller-supplied)
    AddonCpp o-- OutputHandlerInterface : uses
    AddonJs o-- AddonCpp : wraps
```

<details>
<summary>📊 LLM-Friendly: API Class Relationships</summary>

**Component Hierarchy:**

1. **model::IModel** (Virtual Interface - Base Contract)
   - Required methods:
     - `getName() → string`
     - `process(const std::any& input) → std::any` - Main processing entry point
     - `runtimeStats() → RuntimeStats`
   - Optional interfaces (mixins):
     - `IModelAsyncLoad` - Asynchronous weight loading
     - `IModelCancel` - Job cancellation support
     - `IModelMultiprocessor` / `IModelCancelById` / `IModelJobStats` - Concurrent processing, per-job cancel, and per-job stats, required for `MultiJobScheduler`

2. **OutputHandlerInterface<T>** (Virtual Interface - Output Type Handling)
   - Handles type erasure via `std::any`
   - Methods: `canHandle(any)`, `handleOutput(any) → T`
   - Concrete implementations: `CppContainerOutputHandler<T>`, `JsStringOutputHandler`, etc.

3. **AddonCpp** (Non-Template Class - Framework Core)
   - Constructor: Takes output callback, model, and an optional `IJobScheduler` (defaults to a single-job scheduler when omitted)
   - Job execution: `runJob(std::any input)` / `runExclusiveJob(...)` - admits jobs via the scheduler and returns the `JobId` it assigned (`std::nullopt` when rejected)
   - Cancellation: `cancelJob(JobId id = kNoJobId)` cancels one job; `cancelAllJobs()` cancels every job live at call time; `liveJobIds()` + `cancelJobs(ids)` support snapshot-based cancel-all (the JS binding snapshots on its thread; on the tagged multi-job path ids are never reused, so jobs admitted after the request survive the deferred cancellation — the untagged single-job path only snapshots the slot sentinel, which cannot pin a specific job)
   - Introspection: `activeJobs()` - number of in-flight + queued jobs per the scheduler
   - Lifecycle: `activate()` - Start processing

4. **AddonJs** (Non-Template Class - JavaScript Wrapper)
   - Wraps AddonCpp with JavaScript integration
   - Methods: `loadWeights()`, `activate()`, `runJob()`, `cancelJob(optional id)`, `activeJobs()`

5. **IJobScheduler** (Internal Interface - Job Admission Strategy)
   - Admission strategy AddonCpp delegates job execution to; a caller may supply one, otherwise AddonCpp builds a default
   - **SingleJobScheduler** - one job at a time on a dedicated thread, cancellation via `IModelCancel`; this is the default
   - **MultiJobScheduler** - fixed worker pool + bounded waiting queue, each admitted job tagged with a scheduler-minted `JobId` (returned to the caller, never reused) so outputs can be correlated, opt-in per-job cancellation via `IModelCancelById`, and exclusive-job admission for e.g. finetune/inference mutual exclusion

**Usage Pattern:**

```cpp
// C++ addon
auto handler = std::make_shared<
    out_handl::CppContainerOutputHandler<std::set<std::string>>>();

out_handl::OutputHandlers<out_handl::OutputHandlerInterface<void>> outputHandlers;
outputHandlers.add(handler);

auto outputCallback = std::make_unique<OutputCallBackCpp>(std::move(outputHandlers));
auto addon = std::make_unique<AddonCpp>(
    std::move(outputCallback),
    std::make_unique<MyModel>()
);

addon->activate();
addon->runJob(std::any(std::string("Hello")));
```

</details>

### Internal Architecture

#### Architectural Pattern

The library follows a **pluggable scheduling model** behind `IJobScheduler`, with a **single-job scheduler as the default** for addons that use `AddonCpp`. A caller wanting concurrent jobs opts into `MultiJobScheduler`, which runs a fixed worker pool instead of one dedicated thread. Some consumers, such as synchronous `AddonJs` integrations, may intentionally run model work on the caller thread.

- **Type erasure via `std::any`** - Model receives and returns `std::any` for flexible input/output types
- **Pluggable job scheduler (`IJobScheduler`)** - `SingleJobScheduler` processes one job at a time (the default); `MultiJobScheduler` admits several concurrently across a worker pool, both with cancellation support
- **Dedicated processing thread(s)** - Isolates heavy inference work from the JavaScript event loop; one thread for `SingleJobScheduler`, one per worker for `MultiJobScheduler`
- **Mutex-protected synchronization** - Thread-safe job execution and cancellation
- **RAII** throughout for automatic resource management

```mermaid
graph TB
    subgraph "JavaScript Thread (UV Event Loop)"
        JS_APP[JavaScript Application]
        JS_BRIDGE[JsInterface Methods]
        ASYNC_CB[UV Async Callback]
    end
    
    subgraph "Processing Thread(s)"
        JOB_RUNNER[IJobScheduler impl:<br/>SingleJobScheduler or<br/>MultiJobScheduler worker#40;s#41;]
        MODEL[Model.process#40;std::any#41;]
    end
    
    subgraph "Synchronization Layer"
        MUTEX[Mutex & Condition Variables]
        OUTPUT_QUEUE[Output Queue]
        OUTPUT_HANDLERS[Output Handlers]
    end
    
    JS_APP -->|Call addon.runJob| JS_BRIDGE
    JS_BRIDGE -->|Signal| MUTEX
    MUTEX -->|Wake| JOB_RUNNER
    JOB_RUNNER -->|Call process| MODEL
    MODEL -->|Return std::any| JOB_RUNNER
    JOB_RUNNER -->|Route output| OUTPUT_HANDLERS
    OUTPUT_HANDLERS -->|Queue| OUTPUT_QUEUE
    OUTPUT_QUEUE -->|uv_async_send| ASYNC_CB
    ASYNC_CB -->|Invoke| JS_APP
    
    style MUTEX fill:#ffe1e1
    style OUTPUT_QUEUE fill:#ffe1e1
```

<details>
<summary>📊 LLM-Friendly: Threading Architecture</summary>

**Thread Model:**

The system uses **two threads** with **shared memory** synchronized via **mutex and condition variables**:

**Thread 1: JavaScript Thread (UV Event Loop)**
- Runs user JavaScript code
- Handles all JavaScript API calls (runJob, cancel, etc.)
- Receives async callbacks with model outputs

**Thread 2: Processing Thread(s) (Dedicated C++ Thread(s))**
- Runs inference workloads via the active `IJobScheduler` implementation: one dedicated thread for `SingleJobScheduler` (the default), or one thread per worker for an opt-in `MultiJobScheduler`
- Calls `model->process(const std::any&)` (or `process(input, id)` for the multi-job path)
- Blocks for seconds/minutes on model processing
- Isolated from JavaScript event loop

**Synchronization Layer (Shared Between Threads)**
- `MUTEX` - std::timed_mutex protecting shared state
- `OUTPUT_QUEUE` - std::vector of outputs waiting for JS delivery
- Condition variables for thread wake-up

**Data Flow Steps:**

1. **JS → C++ (Job Submission)**
   - JS calls `addon.runJob(input)` → JsInterface method
   - Lock mutex → Pass job to the scheduler (`SingleJobScheduler` by default, or `MultiJobScheduler` if configured) → Signal condition variable
   - Return immediately (non-blocking)

2. **C++ Processing**
   - Scheduler wakes from wait
   - Copies job input, releases lock
   - Calls `model->process(input)` **while mutex unlocked**
   - Output handlers convert result

3. **C++ → JS (Output Delivery)**
   - Lock mutex → Add output to OUTPUT_QUEUE → Unlock
   - Call `uv_async_send()` to wake JavaScript thread

4. **JS Callback Invocation**
   - UV event loop invokes async callback
   - Invoke user's outputCb(event, data) for each output

</details>

### Core Components

#### C++ Components

**AddonCpp.hpp - Main Framework Class**

**Responsibility:** Orchestrates addon lifecycle, manages job execution, coordinates with output handlers

**Key Internals:**
- **Model:** `std::unique_ptr<model::IModel>` - Virtual interface to model implementation
- **IJobScheduler:** Pluggable job admission strategy (defaults to `SingleJobScheduler` when the caller supplies none)
- **Output Queue:** `OutputQueue` - Thread-safe output queue; each entry carries the originating `JobId`
- **Output Callback:** `OutputCallBackInterface` - Handles output delivery

**job/SingleJobScheduler.hpp - Single Job Execution (default)**

**Responsibility:** Executes a single job at a time on a dedicated thread with cancellation support.

**Key Features:**
- Single job execution (not a queue); an accepted job is identified as `kNoJobId`, since a single slot cannot correlate outputs to a tagged request
- Cancellation via `IModelCancel` interface
- Lock released during `model->process()` to allow cancellation
- Thread-safe job submission

**job/MultiJobScheduler.hpp - Concurrent Job Execution (opt-in)**

**Responsibility:** Admits up to `maxConcurrency` jobs at once onto a fixed worker pool, each driving `model->process(input, id)` in parallel, with a bounded waiting-room queue beyond the pool

**Key Features:**
- FIFO admission queue with O(1) cancel-while-queued via an id → queue-node index
- Mints each admitted job's `JobId` (monotonic, never reused) and returns it from `runJob`, so late terminal events can never be attributed to a newer job
- Back-pressure: `runJob` rejects (`std::nullopt`) once in-flight + queued would exceed `maxConcurrency + queueCapacity`
- Per-job cancellation via `IModelCancelById` (`cancel(id)`); whole-model `cancelAll()` always available; `cancelJobs(liveJobIds())` is the snapshot form (falls back to the whole-model cancel when the model lacks `cancelById`)
- `runExclusiveJob` reserves the model for one job at a time (e.g. finetune vs. inference mutual exclusion)

**Output Handlers - Output Type Routing**

**Responsibility:** Convert model output (`std::any`) to appropriate format for C++ or JavaScript

**Key Implementations:**
- **C++ Handlers:**
  - `CppContainerOutputHandler<ContainerT>` - Stores results in thread-safe container
  - `CppQueuedOutputHandler<T>` - Stores results in thread-safe queue
  - `CppLogMsgOutputHandler` - Logs messages via QLOG
  - `CppErrorOutputHandler` - Logs errors via QLOG
- **JavaScript Handlers:**
  - `JsStringOutputHandler` - Converts strings to JavaScript strings
  - `JsTypedArrayOutputHandler<T>` - Converts vectors to JavaScript typed arrays

**BlobsStream.hpp & JsBlobsStream.hpp - Streaming Weight Loader**

**Responsibility:** Provides `std::streambuf` interface over JavaScript-owned memory blobs

**Key Design:**
- `BlobsStream<T>` implements standard `std::basic_streambuf<T>` interface
- Zero-copy access to JavaScript ArrayBuffers
- Supports sharded models (GGUF multi-file)

**JsInterface.hpp - Binding Surface**

**Responsibility:** Shared helper surface used by package `binding.cpp` files for `createInstance`, `loadWeights`, `activate`, `runJob`, `cancel`, `destroyInstance`, and `setLogger` style entry points.

**Key Design:**
- Keeps addon bindings consistent across packages while leaving model-specific parsing in each addon
- Centralizes handle safety and lifecycle conventions around `AddonJs`
- Numeric job ids received from JavaScript are validated (finite, non-negative, integral, at most 2^53 − 1) before use as a `JobId`; anything else is rejected with an `InvalidArgument` error

#### Lifecycle and Teardown

`AddonCpp` owns the model, the scheduler, and the output callback. Construction wires them together and starts the scheduler's thread(s); `activate()` additionally waits for asynchronous weight loading when the model supports it.

Explicit destruction while the environment is usable upholds two guarantees:

- **Every admitted job ends with exactly one terminal event.** `~AddonCpp` destroys the scheduler before stopping the output callback, so the terminal errors the scheduler queues for still-admitted jobs ("Job cancelled: scheduler destroyed") are notified while the callback can still deliver them.
- **Cancellable work is stopped before joining.** A scheduler destructor fires the model's supported cancel hook before joining its workers. The cancel only fires while a job is actually in flight; an idle scheduler never touches the model. Without cancellation support, destruction waits for processing to finish.

Environment teardown has a separate discard-and-retire path. `JsInterface` registers an `AddonEnvironment` for each environment and removes only that environment's instances from the registry when shutdown begins. The coordinator retains their JS wrappers and weight resources while native owners retire. Model cancellation and scheduler destruction run off the JS loop; a deferred teardown registration keeps the environment and loop available until native retirement and loop-side reference cleanup finish. Other environments keep their own instances.

`OutputCallBackJs` stops dispatch when its teardown hook runs, discards pending output, and rejects later notifications. Its state mutex serializes `uv_async_send()` against handle closure; queue draining never holds that mutex because producers notify while holding the queue mutex. Normal explicit unload still flushes output on the JS loop. Both paths release callback references on that loop, wake pending `stop()` waiters, and close the async handle exactly once. A separate deferred registration retains callback state until the close callback runs. An interrupted environment does not receive terminal events or remaining output.

#### Async JS Tasks and Env Teardown

`JsAsyncTask` (`JsUtils.hpp`) backs every binding that hands JavaScript a Promise for blocking native work — `cancel()` is the one that matters in practice. `run(env, work)` resolves with `undefined`. `run(env, work, marshal)` resolves with `marshal(env, result)`, where `work` returns the result on the worker thread and `marshal` converts it to a JavaScript value on the loop. A throw from either rejects the Promise with the same `code` and `message` as an error thrown through `JSCATCH`: a `StatusError`'s code, otherwise `INTERNAL_ERROR`. `marshal` runs with an empty JavaScript stack, so libjs hands an exception thrown there to the uncaught exception handler, and the Promise rejects with the `JSLibraryError` code. `run(env, work)` takes only `work` that returns nothing. Its ordering contract is what keeps an awaited `cancel()` safe to follow with `destroyInstance()`, and it is easy to break by accident:

- **The work functor is loop-owned, never worker-owned.** It lives in the task's `CallbackData` on the JavaScript loop; the detached worker thread only *runs* it. Its captures are commonly the last `shared_ptr` to the `AddonCpp`, whose destructors are JS-facing, so a worker-owned copy would be destroyed after `uv_async_send` — off-loop, racing an env that may already be gone.
- **Captures are released before the Promise settles.** Completion destroys the work functor first, marshals the result, then releases the marshal functor and the result, and only then settles. Otherwise an awaiting caller can proceed into `destroyInstance()` while the finished task still owns the addon and the (potentially multi-gigabyte) model it holds, deferring the free until a later libuv close callback. The close callback still clears the functors and the result as a fallback for paths where completion never runs, such as a worker thread that failed to start.
- **Env teardown is deferred, not raced.** A dying env (worklet terminate, unload) marks the task's env dead but deliberately does not finish the deferred teardown; the loop keeps running until the worker is done and the close callback finishes the handshake. Once the env is marked dead, completion skips every JS operation, including `marshal`, and abandons the Promise — its env is going away with it.

`run()` starts a detached thread for every task. `runOn(env, executor, work)` and `runOn(env, executor, work, marshal)` take the same work and marshal, but post the work to an `IAsyncTaskExecutor` (`AsyncTaskExecutor.hpp`) that the addon owns. An addon uses one to bound how many tasks run at once, or to keep long tasks from holding up short ones. The executor's `post()` returns a ticket, which is never reused, and `cancel(ticket)` removes a task that has not started. The ordering contract above holds unchanged, with one addition:

- **A queued task does not hold up env teardown.** The teardown hook cancels a task that is still queued on its executor. That task never runs or settles, so the hook closes the task's handle itself, and the close callback finishes the deferred teardown. A dying env therefore waits only for a task that has already started, not for every task queued ahead of its own. The worker marks the task as started before it runs it, and once the hook sees that, it does not call the executor. The hook can still call `cancel()` for a task that starts at the same moment, so the executor must outlive each task until its Promise settles or its env has been torn down. An executor destroyed on the JS thread, once it holds no tasks and its threads have finished, meets that.

When the executor does not accept the task, `runOn()` throws a `StatusError`, as `run()` does when it cannot start its thread. Both run the same close handshake, so the registered teardown never blocks. The Promise they created is never returned, so they resolve it with `undefined` to release its deferred, because a rejection would be reported as unhandled.

### Bare Runtime Integration

#### Key Bare APIs Used

1. **Native Addon System:**
   - `BARE_MODULE(name, init)` macro for addon registration
   - `js_define_methods()` for function exports

2. **Event Loop Integration:**
   - `js_get_env_loop()` to access UV loop
   - `uv_async_t` for cross-thread callbacks
   - `uv_async_send()` to wake JavaScript thread

3. **Value Management:**
   - `js_create_reference()` / `js_delete_reference()` for GC control
   - `js_handle_scope_t` for temporary value lifetime

---

## 3. Architecture Decisions

### Decision 1: Type Erasure via std::any

<details>
<summary>⚡ TL;DR</summary>

**Chose:** `std::any` for input/output type erasure in `IModel::process()`  
**Why:** JavaScript types are dynamic; std::any aligns with this. Simpler API without complex templates.  
**Cost:** Runtime type checking, some overhead

</details>

**Context**

Need a flexible interface supporting diverse model backends with different input/output types.

**Decision**

Use `std::any` in the model interface: `process(const std::any& input) → std::any`

**Rationale**
- JavaScript types are inherently dynamic
- Simpler API than complex template machinery
- Models handle their own type casting internally
- Output handlers convert `std::any` to specific types

### Decision 2: Dedicated Processing Thread

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Dedicated std::thread(s) owned by the job scheduler (`SingleJobScheduler` by default)  
**Why:** Need cancellation support, persistent model state  
**Cost:** One thread per addon instance (one per worker for the opt-in `MultiJobScheduler`)

</details>

**Context**

Inference is CPU-intensive and blocking (seconds to minutes per job), must integrate with JavaScript event loop.

**Decision**

Spawn dedicated `std::thread`(s) for processing inside the active `IJobScheduler` implementation — `SingleJobScheduler` by default, or an opt-in `MultiJobScheduler` worker pool (see Decision 5).

**Rationale**
- **Cancellation:** Can interrupt long-running jobs via `IModelCancel`
- **State:** Model state persists across jobs
- **Isolation:** Processing doesn't compete with UV event loop

### Decision 3: Streaming Weight Loading

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Streaming via custom std::streambuf over JS ArrayBuffers  
**Why:** Zero-copy, responsive UI, supports sharded models

</details>

**Decision**

Implement custom `std::streambuf` over JavaScript-owned ArrayBuffers with chunked streaming.

### Decision 4: Why Bare Runtime

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Bare runtime instead of Node.js/Electron  
**Why:** Mobile support (iOS/Android), lightweight, modern addon API

</details>

### Decision 5: Pluggable Job Scheduler Strategy

<details>
<summary>⚡ TL;DR</summary>

**Chose:** `IJobScheduler` strategy interface, with `SingleJobScheduler` (one job at a time) as the default and an opt-in `MultiJobScheduler` (worker pool + bounded queue) for concurrent decode  
**Why:** Keep the common single-request case simple while letting models that support batching (e.g. llama.cpp continuous batching) admit and run several jobs at once  
**Cost:** Two scheduler implementations to maintain; a caller-supplied scheduler must be built against the same model instance passed to `AddonCpp` (verified at construction)

</details>

**Context**

Most addons serve one request at a time, and a single-slot scheduler matches that. A model that can decode several requests together (cross-request continuous batching, e.g. llama.cpp) instead needs the framework to admit several jobs at once and to correlate their interleaved outputs.

**Decision**

Job admission sits behind an `IJobScheduler` interface (`start`, `runJob`, `runExclusiveJob`, `cancel`, `cancelAll`, `liveJobIds`, `cancelJobs`, `activeJobs`). `AddonCpp` builds a `SingleJobScheduler` when the caller supplies none. A caller wanting concurrency constructs a `MultiJobScheduler` (sized to a worker count, with a bounded waiting-room queue and FIFO admission) and passes it to the `AddonCpp` constructor; the scheduler mints each admitted job's `JobId` itself (monotonic, never reused) and returns it from `runJob`, so concurrent outputs can be correlated back to their request without the caller inventing ids, and `runExclusiveJob` lets an addon reserve the model for one job at a time (e.g. a finetune) regardless of which scheduler is active.

**Rationale**
- **Simple by default:** An addon that supplies no scheduler gets single-job semantics: one job in flight, every other `runJob()` call rejected until it finishes.
- **Capability-gated:** Multi-job admission requires the model to implement `IModelMultiprocessor`; a model that can't run concurrently is never handed more than one job, regardless of which scheduler wraps it.
- **Correlated output:** Every event (result, error, jobEnded) carries the admitting job's `JobId`, so a multi-job consumer's output callback can route interleaved events without inventing its own correlation.
- **Exactly one terminal event per admitted job:** Id routing is the scheduler's own responsibility (`queuedIndex_` in `MultiJobScheduler`), and every admitted job — including one dropped from the queue by cancellation or teardown — receives exactly one terminal event, so a consumer can reconcile every admission against a completion.
- **Bounded teardown:** A scheduler destructor fires the model's cancel hook (when the model supports one, and only while a job is actually in flight) before joining its workers, so teardown latency is bounded by the model's cancel latency rather than the remaining job duration.

**Trade-offs**

✅ **Benefits:**
- Single-job addons keep the simple mental model and unchanged behavior
- Multi-job addons get real concurrency without forking the framework
- Clear, per-scheduler cancellation semantics (single-slot vs. per-id vs. cancel-all)

❌ **Drawbacks:**
- No priority scheduling in either scheduler (FIFO only)
- Two implementations of the same interface to keep in sync
- `MultiJobScheduler` requires the model to implement additional optional interfaces (`IModelMultiprocessor`, `IModelCancelById`) to get full functionality

### Decision 6: Output Events via Callbacks

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Event callbacks instead of Promises  
**Why:** Supports streaming (multiple outputs per job), diverse event types

</details>

### Decision 7: Multiple Optional Interfaces

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Separate interfaces (`IModel`, `IModelAsyncLoad`, `IModelCancel`) instead of single monolithic interface  
**Why:** Models implement only what they need; simpler tests; capability detection via null checks. Follows good practices for maintanable code, according to the interface segregation principle of SOLID.

</details>

**Context**

Different inference models have different capabilities:
- Some support cancellation, others don't
- Some load weights asynchronously, others load synchronously at construction
- All models must process input and return output

**Decision**

Split model capabilities into separate interfaces:
- `IModel` - Required base interface (`process()`, `getName()`, `runtimeStats()`)
- `IModelAsyncLoad` - Optional interface for streaming weight loading
- `IModelCancel` - Optional interface for job cancellation

**Rationale**

1. **No Empty Implementations:** Models only implement interfaces they actually support. An OCR model that doesn't support cancellation simply doesn't inherit from `IModelCancel`—no need to implement a `cancel()` method that throws "not supported" or does nothing.

2. **Concise Tests:** Tests for a simple model don't need to mock or stub unused capabilities. Testing a model without async loading doesn't require setting up fake streambufs or weight loading infrastructure.

3. **Capability Detection via Null Checks:** The framework can detect capabilities at runtime with simple null pointer checks:
   ```cpp
   // In AddonCpp constructor
   auto* asyncLoad = dynamic_cast<IModelAsyncLoad*>(model.get());
   if (asyncLoad != nullptr) {
       // Enable weight streaming infrastructure
   }
   
   auto* cancelable = dynamic_cast<IModelCancel*>(model.get());
   // The scheduler can check cancelable != nullptr before calling cancel()
   ```
   This is cleaner than:
   - Throwing exceptions from empty implementations
   - Boolean flags like `supportsCancel()` that can get out of sync
   - Try-catch blocks around every optional operation

4. **Easy Feature Extension:** Adding new optional capabilities (e.g., `IModelBatching`) requires only a new interface—existing models are unaffected.

**Trade-offs**

✅ **Benefits:**
- Clean separation of concerns
- No dead code in model implementations
- Simpler, focused tests
- Runtime capability detection without exceptions
- Easy to extend with new optional interfaces

❌ **Drawbacks:**
- Requires `dynamic_cast` for capability detection (minor runtime cost)
- Multiple inheritance when implementing multiple optional interfaces
- Slightly more complex type hierarchy

### Decision 8: Output Handlers Pattern

<details>
<summary>⚡ TL;DR</summary>

**Chose:** Pluggable output handlers with `OutputHandlerInterface<T>` instead of hardcoded output conversion  
**Why:** Uniform pattern for all output types (data, errors, logs); extensible without modifying base classes; follows the Open-Closed Principle

</details>

**Context**

Models produce various output types that need conversion:
- Inference results (strings, vectors, typed arrays)
- Errors that need to reach JavaScript
- Log messages for debugging
- Runtime statistics

Different environments need different conversions:
- C++ tests need outputs stored in thread-safe containers
- JavaScript needs outputs converted to JS values (`js_value_t*`)

**Decision**

Implement a pluggable output handler system:
- `OutputHandlerInterface<T>` - Base interface with `canHandle()` and `handleOutput()`
- `BaseOutputHandler<HandledT, OutT>` - Template base with type-checked conversion
- `OutputHandlers<T>` - Container that routes outputs to matching handlers

**Rationale**

1. **Uniform Pattern for All Output Types:** Errors, logs, and inference outputs all use the same handler pattern:
   ```cpp
   // C++ handlers
   struct CppErrorOutputHandler : BaseOutputHandler<void, Output::Error> { ... };
   struct CppLogMsgOutputHandler : BaseOutputHandler<void, Output::LogMsg> { ... };
   struct CppContainerOutputHandler<T> : BaseOutputHandler<void, T> { ... };
   
   // JavaScript handlers  
   struct JsErrorOutputHandler : JsBaseOutputHandler<Output::Error> { ... };
   struct JsLogMsgOutputHandler : JsBaseOutputHandler<Output::LogMsg> { ... };
   struct JsStringOutputHandler : JsBaseOutputHandler<std::string> { ... };
   ```
   This consistency simplifies understanding and maintenance.

2. **Extensibility Without Modifying Base Classes:** Adding support for a new output type requires only creating a new handler class—no changes to `AddonCpp`, the job schedulers, or other framework code:
   ```cpp
   // Add support for a new custom output type
   struct JsCustomTypeOutputHandler : JsBaseOutputHandler<MyCustomType> {
       JsCustomTypeOutputHandler()
           : JsBaseOutputHandler<MyCustomType>(
               [this](const MyCustomType& data) -> js_value_t* {
                   return convertToJs(this->env_, data);
               }) {}
   };
   
   // Register it
   outputHandlers.add(std::make_shared<JsCustomTypeOutputHandler>());
   ```
   This follows the **Open-Closed Principle**: open for extension, closed for modification.

3. **Environment-Specific Implementations:** Same model code works in both C++ tests and JavaScript runtime by swapping handler sets:
   - **C++ tests:** Use `CppContainerOutputHandler` to collect results in a `std::set` or `std::vector`
   - **JavaScript runtime:** Use `JsStringOutputHandler`, `JsTypedArrayOutputHandler`, etc.

4. **Type-Safe Routing:** The `canHandle()` method enables runtime type dispatch from `std::any` while maintaining type safety within each handler.

**Trade-offs**

✅ **Benefits:**
- Consistent pattern for all output types (data, errors, logs, stats)
- Add new output conversions without touching framework code
- Same model works in C++ tests and JavaScript runtime
- Clear separation between output production and consumption

❌ **Drawbacks:**
- Indirection through handler lookup (minor runtime cost)
- Requires registering handlers upfront
- Handler order matters if types overlap (first match wins)

---

## 4. Technical Debt

### Implementation Issues

#### 1. Insufficient Error Messages

**Status:** Many errors report generic "InternalError" without context.

**Plan:** Add structured error data with context.

#### 2. No Metrics/Observability

**Status:** No built-in instrumentation hooks for monitoring.

**Plan:** Add optional metrics callback.

### Design Limitations

#### 4. Header-Only Design

**Status:** All code in headers due to template implementations.

**Impact:** Increases compilation time for addons.

---

**Last Updated:** 2026-07-07
**Maintainer:** QVAC Team
