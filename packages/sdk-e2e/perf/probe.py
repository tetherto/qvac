# One measured Python process: tetherto-qvac-sdk's Client on the arm's @qvac/sdk
# worker (QVAC_SDK_DIR). Prints {"mark": n} lines and one {"result": ...} line as
# probe.mjs does, with its field names, so report.mjs reads both the same way.
import time

# Cold start counts the SDK's import, as probe.mjs does.
T0 = time.perf_counter() * 1000

import asyncio  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402

from tetherto.qvac_sdk import (  # noqa: E402
    Client,
    EmbedRequest,
    completion,
    embed,
    load_model,
    models,
    unload_model,
)
from tetherto.qvac_sdk.methods import heartbeat  # noqa: E402
from tetherto.qvac_sdk.schemas import HeartbeatRequest  # noqa: E402

# A model the version's registry lacks is skipped, as in probe.mjs.
GTE_LARGE_FP16 = getattr(models, "GTE_LARGE_FP16", None)
LLAMA_3_2_1B_INST_Q4_0 = getattr(models, "LLAMA_3_2_1B_INST_Q4_0", None)


def now():
    return time.perf_counter() * 1000


async def complete(t, model_id, predict):
    run = completion(
        t,
        model_id=model_id,
        history=[
            {
                "role": "user",
                "content": "Write a short story about a lighthouse keeper.",
            }
        ],
        generation_params={"temperature": 0, "seed": 1, "predict": predict},
    )
    a = last = now()
    gaps, stats = [], None
    async for e in run.events:
        if e.type == "contentDelta":
            t1 = now()
            gaps.append(t1 - last)
            last = t1
        elif e.type == "completionStats":
            stats = e.stats.model_dump(mode="json", by_alias=True)
    return {
        "totalMs": now() - a,
        "ttftMs": gaps[0],
        "itlMs": gaps[1:],
        # The engine's own count where it reports one: the RPC may coalesce tokens into fewer deltas.
        "tokens": (stats or {}).get("generatedTokens", len(gaps)),
        "stats": stats,
    }


async def main():
    async with Client() as client:
        t = client.transport
        await heartbeat(t, HeartbeatRequest(type="heartbeat"))
        out = {"coldMs": now() - T0, "heartbeatMs": []}
        for _ in range(300):
            a = now()
            await heartbeat(t, HeartbeatRequest(type="heartbeat"))
            out["heartbeatMs"].append(now() - a)
        if GTE_LARGE_FP16:
            embed_id = await load_model(
                t, model_src=GTE_LARGE_FP16, model_type="llamacpp-embedding"
            )
            request = EmbedRequest.model_validate(
                {"type": "embed", "modelId": embed_id, "text": "The quick brown fox."}
            )
            out["embedMs"] = []
            for _ in range(50):
                a = now()
                await embed(t, request)
                out["embedMs"].append(now() - a)
            await unload_model(t, embed_id)

        async def load_llama():
            return await load_model(
                t,
                model_src=LLAMA_3_2_1B_INST_Q4_0,
                model_type="llamacpp-completion",
                model_config={"ctxSize": 2048},
            )

        if LLAMA_3_2_1B_INST_Q4_0:
            a = now()
            model_id = await load_llama()
            out["llama"] = {"loadMs": now() - a, **(await complete(t, model_id, 128))}
            await unload_model(t, model_id)

        # The memory cycles load Llama, so a version without it has no marks.
        for i in range(4 if LLAMA_3_2_1B_INST_Q4_0 else 0):
            model_id = await load_llama()
            await complete(t, model_id, 32)
            await unload_model(t, model_id)
            print(json.dumps({"mark": i}), flush=True)
            await asyncio.sleep(2.5 if os.name == "nt" else 0.5)  # as probe.mjs waits
    print(json.dumps({"result": out}), flush=True)


asyncio.run(main())
