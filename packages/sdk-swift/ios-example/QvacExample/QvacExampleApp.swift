import QvacSDK
import QvacWorker
import SwiftUI

@main
struct QvacExampleApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct ContentView: View {
    @State private var status = "Starting the worker"
    @State private var answer = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("Status") { Text(status) }
                Section("Answer") { Text(answer) }
            }
            .navigationTitle("QVAC")
        }
        .task { await run() }
    }

    private func run() async {
        do {
            let worker = try await QvacWorker.start()
            let client = try await QvacClient.connect(ipc: worker.ipc, worklet: worker.worklet)

            let modelId = try await client.models.load(Models.QWEN3_600M_INST_Q4) { progress in
                Task { @MainActor in status = "Downloading the model: \(Int(progress.percentage))%" }
            }

            status = "Generating"
            let run = try client.completion.run(
                modelId: modelId, prompt: "Name three colors of the rainbow in one sentence.")
            for try await token in run { answer += token }
            let stats = try await run.stats()
            status = "Done at \(Int(stats?.tokensPerSecond ?? 0)) tokens per second"

            try await client.models.unload(modelId)
            await client.close()
        } catch {
            status = "Failed: \(error)"
        }
    }
}
