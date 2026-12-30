#pragma once

#include <optional>
#include <string>

// Per-request values the chat-template render needs, as opposed to the
// sampler overrides in `GenerationParams`. Set on the context before prefill
// (single path: `LlamaModel::processPromptImpl`, cleared with the sampler
// restore; batch path: `ContinuousBatchScheduler::submitLocked`, dies with
// the slot driver). Lives in its own header because both `LlmContext` and
// `SequenceDriver` consume it and `LlmContext.hpp` includes
// `SequenceDriver.hpp`.
struct RenderOverrides {
  // "auto" | "none" | "required" | <declared function name>.
  std::optional<std::string> toolChoice;
  // Unset keeps fabric's default of one call per response.
  std::optional<bool> parallelToolCalls;
  std::optional<std::string> reasoningEffort;
  // The request's JSON Schema text. Handed to the render only for Inkling,
  // whose answer opens a block before the JSON (see `isInklingTemplate`);
  // every other template gets the sampler-side OUTPUT_FORMAT grammar alone.
  std::optional<std::string> jsonSchema;
  bool continueFinalMessage = false;
};
