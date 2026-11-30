// Runs fabric's chat layer on metadata-only GGUFs (see gguf_meta_only.py) and prints,
// per model and scenario, the chat format, its thinking tags and preserved tokens, and
// how each special token in them renders. One JSON object per line; read it with
// chat_format_report.py.
//
// Usage: chat_format_audit --out <audit.jsonl> <model.meta.gguf>...
//
// Scenarios: tools 0/1 x enable_thinking 1/0, one user turn, generation prompt on.
// TEMPLATE_FILE=<path> overrides the GGUF's chat template (for a model whose own GGUF
// fails vocab-only loading: run its template on a same-vocabulary model).
//
// Build against the fabric ref under test (llama-common, CPU only), see
// references/chat-format-check.md.
#include "chat.h"
#include "common.h"
#include "llama.h"

#include <nlohmann/json.hpp>

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <set>
#include <string>
#include <vector>

using json = nlohmann::ordered_json;

static void log_cb(ggml_log_level level, const char * text, void *) {
    if (level == GGML_LOG_LEVEL_ERROR) {
        fputs(text, stderr);
    }
}

static const char * attr_name(llama_token_attr a) {
    if (a & LLAMA_TOKEN_ATTR_CONTROL) return "CONTROL";
    if (a & LLAMA_TOKEN_ATTR_UNKNOWN) return "UNKNOWN";
    if (a & LLAMA_TOKEN_ATTR_USER_DEFINED) return "USER_DEFINED";
    if (a & LLAMA_TOKEN_ATTR_NORMAL) return "NORMAL";
    if (a & LLAMA_TOKEN_ATTR_BYTE) return "BYTE";
    return "OTHER";
}

static bool hidden_by_default(const llama_vocab * vocab, llama_token t) {
    char buf[256];
    return llama_token_to_piece(vocab, t, buf, sizeof(buf), 0, false) <= 0;
}

// Token text can hold partial UTF-8; replace it rather than abort the whole sweep.
static std::string dump(const json & j) {
    return j.dump(-1, ' ', false, json::error_handler_t::replace);
}

static json token_info(const llama_vocab * vocab, llama_token t) {
    return json{
        {"id", t},
        {"text", common_token_to_piece(vocab, t, true)},
        {"attr", attr_name(llama_vocab_get_attr(vocab, t))},
        {"eog", llama_vocab_is_eog(vocab, t)},
        {"hidden_by_default", hidden_by_default(vocab, t)},
    };
}

int main(int argc, char ** argv) {
    llama_log_set(log_cb, nullptr);
    llama_backend_init();

    std::string override_tmpl;
    const char * template_file = getenv("TEMPLATE_FILE");
    if (const char * f = template_file) {
        std::ifstream in(f, std::ios::binary);
        override_tmpl.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
        // An empty override would fall back to the model's own template under this file's name.
        if (override_tmpl.empty()) {
            fprintf(stderr, "TEMPLATE_FILE %s is unreadable or empty\n", f);
            return 2;
        }
    }
    const std::string template_name = template_file ? template_file : "";

    common_chat_tool tool;
    tool.name        = "get_weather";
    tool.description = "Get the weather";
    tool.parameters  = R"({"type":"object","properties":{"city":{"type":"string"}},"required":["city"]})";

    if (argc < 4 || std::string(argv[1]) != "--out") {
        fprintf(stderr, "usage: %s --out <audit.jsonl> <model.meta.gguf>...\n", argv[0]);
        return 2;
    }
    FILE * out = fopen(argv[2], "w");
    if (!out) {
        fprintf(stderr, "cannot write %s\n", argv[2]);
        return 2;
    }

    int failures = 0;
    for (int i = 3; i < argc; i++) {
        const std::string path = argv[i];
        auto mp       = llama_model_default_params();
        mp.vocab_only = true;
        llama_model * model = llama_model_load_from_file(path.c_str(), mp);
        if (!model) {
            fprintf(out, "%s\n", dump(json{{"model", path}, {"template_file", template_name}, {"error", "load failed"}}).c_str());
            failures++;
            continue;
        }
        const llama_vocab * vocab = llama_model_get_vocab(model);
        char arch[128] = {0};
        llama_model_meta_val_str(model, "general.architecture", arch, sizeof(arch));

        common_chat_templates_ptr tmpls;
        try {
            tmpls = common_chat_templates_init(model, override_tmpl);
        } catch (const std::exception & e) {
            fprintf(out, "%s\n", dump(json{{"model", path}, {"arch", arch}, {"template_file", template_name}, {"error", std::string("template init: ") + e.what()}}).c_str());
            failures++;
            llama_model_free(model);
            continue;
        }

        for (int with_tools = 0; with_tools < 2; with_tools++) {
            for (int thinking = 1; thinking >= 0; thinking--) {
                common_chat_templates_inputs in;
                common_chat_msg user;
                user.role    = "user";
                user.content = "What is the weather in Tokyo?";
                in.messages  = {user};
                in.use_jinja = true;
                in.add_generation_prompt = true;
                in.enable_thinking       = thinking;
                if (with_tools) {
                    in.tools = {tool};
                }
                json row{{"model", path}, {"arch", arch}, {"tools", (bool) with_tools}, {"thinking", (bool) thinking},
                         {"template_file", template_name}};
                common_chat_params p;
                try {
                    p = common_chat_templates_apply(tmpls.get(), in);
                } catch (const std::exception & e) {
                    row["error"] = std::string("apply: ") + e.what();
                    fprintf(out, "%s\n", dump(row).c_str());
                    continue;
                }
                row["format"]            = common_chat_format_name(p.format);
                row["generation_prompt"] = p.generation_prompt;
                row["thinking_start"]    = p.thinking_start_tag;
                row["thinking_end"]      = p.thinking_end_tags;

                std::set<llama_token> preserved_ids;
                json preserved = json::array();
                for (const auto & text : p.preserved_tokens) {
                    const auto ids = common_tokenize(vocab, text, false, true);
                    json entry{{"string", text}, {"n_tokens", ids.size()}};
                    if (ids.size() == 1) {
                        preserved_ids.insert(ids[0]);
                        entry["token"] = token_info(vocab, ids[0]);
                    }
                    preserved.push_back(entry);
                }
                row["preserved"] = preserved;

                // Special tokens inside the thinking tags, and whether each is preserved.
                std::vector<std::string> tags;
                if (!p.thinking_start_tag.empty()) {
                    tags.push_back(p.thinking_start_tag);
                }
                tags.insert(tags.end(), p.thinking_end_tags.begin(), p.thinking_end_tags.end());
                json tag_tokens = json::array();
                for (const auto & tag : tags) {
                    for (llama_token t : common_tokenize(vocab, tag, false, true)) {
                        if (!hidden_by_default(vocab, t)) {
                            continue;
                        }
                        json info = token_info(vocab, t);
                        info["tag"]       = tag;
                        info["preserved"] = preserved_ids.count(t) > 0;
                        tag_tokens.push_back(info);
                    }
                }
                row["tag_special_tokens"] = tag_tokens;
                fprintf(out, "%s\n", dump(row).c_str());
            }
        }
        llama_model_free(model);
    }
    fclose(out);
    llama_backend_free();
    printf("%d models, %d not loaded\n", argc - 3, failures);
    return failures ? 1 : 0;
}
