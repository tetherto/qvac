#import <Foundation/Foundation.h>
#include "llama.h"
#include "ggml-backend.h"
#include <algorithm>
#include <vector>
#include <chrono>
#include <CommonCrypto/CommonDigest.h>

static double now() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// One engine per process. Both replay the same previously generated continuations.
extern "C" NSString *measure(NSString *path, void (^progress)(NSString *)) {
#ifdef FABRIC
    setenv("QWEN_SHARED_MAPS", "1", 1);
    setenv("QWEN_ADAPT", "1", 1);
    setenv("QWEN_EARLY_GATE", "1", 1);
    setenv("QWEN_QUEUE_PREFETCH", "1", 1);
    setenv("QWEN_ROW_TILE", "1", 1);
    setenv("QWEN_DOWN_Q4_WIDE", "1", 1);
    setenv("QWEN_PREDICT", "1", 1);
    setenv("QWEN_PACK_PATH", [path stringByAppendingString:@".pack"].fileSystemRepresentation, 1);
#else
    setenv("LLAMA_MOE_CACHE_DIRECT_IO", "1", 1);
#endif
    ggml_backend_load_all();
    llama_backend_init();
    auto mp = llama_model_default_params();
    llama_model_tensor_buft_override overrides[] = {
        {R"(\.ffn_(up|down|gate|gate_up)_(ch|)exps)", ggml_backend_cpu_buffer_type()},
        {"per_layer_token_embd", ggml_backend_cpu_buffer_type()}, {}};
    mp.tensor_buft_overrides = overrides;
    mp.load_mode = LLAMA_LOAD_MODE_MMAP;
    mp.lazy_mode = LLAMA_LAZY_MODE_ON;
    mp.n_gpu_layers = 99;
    mp.no_host = true;
    mp.use_extra_bufts = false;
    auto model = llama_model_load_from_file(path.fileSystemRepresentation, mp);
    if (!model) return @"FAIL model";
    char experts[32] = {};
    llama_model_meta_val_str(model, "qwen4exp.expert_used_count", experts, sizeof(experts));
    if (atoi(experts) != 8) return @"FAIL expected eight experts";
    auto cp = llama_context_default_params();
    cp.n_ctx = 512;
    cp.n_batch = 32;
    cp.n_ubatch = 8;
    cp.moe_cache_size = 1536ull << 20;
    cp.moe_cache_cpu_share = 0;
#ifdef FABRIC
    cp.prefetch_weights = false;
#endif
    progress(@"cache");
    auto ctx = llama_init_from_model(model, cp);
    if (!ctx) return @"FAIL context";
    const char *prompts[] = {
        "<|im_start|>user\nExplain merge sort in detail with Python code and a worked example.<|im_end|>\n<|im_start|>assistant\n",
        "<|im_start|>user\nExplain ocean tides in detail with examples of daily and seasonal changes.<|im_end|>\n<|im_start|>assistant\n"
    };
    const auto vocab = llama_model_get_vocab(model);
    NSString *file = [NSBundle.mainBundle pathForResource:@"continuations" ofType:@"json"];
    NSArray *refs = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:file] options:0 error:nil];
    NSMutableString *results = [NSMutableString string];
    for (int p = 0; p < 2; ++p) {
        if (p) llama_memory_clear(llama_get_memory(ctx), true);
        llama_token tokens[64];
        int n = llama_tokenize(vocab, prompts[p], strlen(prompts[p]), tokens, 64, true, true);
        if (n != 22+p || [refs[p] count] < 128) return @"FAIL prompt";
        for (int i = 0; i < 120 && NSProcessInfo.processInfo.thermalState != 0; ++i) {
            progress(@"cooling");
            [NSThread sleepForTimeInterval:1];
        }
        auto thermal = NSProcessInfo.processInfo.thermalState;
        progress([NSString stringWithFormat:@"prefill%d", n]);
        double start = now();
        if (llama_decode(ctx, llama_batch_get_one(tokens, n))) return @"FAIL prefill";
        llama_synchronize(ctx);
        double mid = now();
        llama_token predictions[128];
        for (int i = 0; i < 128; ++i) {
            auto logits = llama_get_logits_ith(ctx, -1);
            if (!logits) return @"FAIL logits";
            predictions[i] = std::max_element(logits, logits + llama_vocab_n_tokens(vocab)) - logits;
            llama_token id = [refs[p][i] intValue];
            if (llama_decode(ctx, llama_batch_get_one(&id, 1))) return @"FAIL decode";
        }
        llama_synchronize(ctx);
        double end = now();
        unsigned char hash[CC_SHA256_DIGEST_LENGTH];
        CC_SHA256(predictions, sizeof(predictions), hash);
        [results appendFormat:@" pp%d=%.4f tg128=%.4f thermal=%ld-%ld hash=", n, n/(mid-start), 128/(end-mid),
                              (long)thermal, (long)NSProcessInfo.processInfo.thermalState];
        for (int i = 0; i < 8; ++i) [results appendFormat:@"%02x", hash[i]];
        progress(results.copy);
    }
    llama_free(ctx);
    llama_model_free(model);
    llama_backend_free();
    return [@"DONE" stringByAppendingString:results];
}
