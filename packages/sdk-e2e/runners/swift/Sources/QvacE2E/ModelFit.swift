import Foundation

private let measuredVerdicts: Set<String> = ["fits", "does-not-fit"]
private let llamaModelTypes: Set<String> = ["llamacpp-completion", "llamacpp-embedding"]

/// JSON, as the JS executor prints its rows.
private func json(_ value: Value) -> String {
    (try? value.encoded()).map { String(decoding: $0, as: UTF8.self) } ?? describe(value)
}

/// The host OS as a case's `unsizedOn` names it (`process.platform` or `Platform.OS` in JS).
private var hostOs: String {
    #if os(macOS)
        "darwin"
    #else
        "ios"
    #endif
}

/// Whether the fitter may answer `unknown` for a case on this host: the host OS is in its
/// `unsizedOn`, or the OS major version is below its `unsizedBelow` entry for the host OS.
private func unsizedHere(_ params: Value) -> Bool {
    if params["unsizedOn"].list.map(jsString).contains(hostOs) { return true }
    guard let floor = params["unsizedBelow"][hostOs].number else { return false }
    return Double(ProcessInfo.processInfo.operatingSystemVersion.majorVersion) < floor
}

extension Runner {
    /// An `assessCase` of catalog/model-fit-tests.ts: assesses the load the resource table runs for
    /// `dep`, without running it, and checks the result as `assess` in
    /// runners/js/shared/executors/model-fit-executor.ts does.
    func assessFit(_ params: Value) async throws -> StepResult {
        let dep = jsString(params["dep"])
        let args = try Resources.loadArgs(try resources.sourceOf(dep))
        let load = Value.object([
            "modelSrc": .string(args.src), "modelType": .string(args.type), "modelConfig": args.config ?? .null,
        ]).compacted()
        let result = try await Wire(worker: worker).send(["type": "assessModelFit", "models": [load]])
        let models = result["models"].list
        guard let model = models.first else {
            return .fail("No per-model result for dep=\"\(dep)\": \(describe(result))")
        }

        // A llama load pinned to the CPU, which the llama fitters answer with `unknown`. No Apple
        // host places llama loads on the CPU by default.
        let device = args.config?["device"].string?.lowercased()
        let cpu = llamaModelTypes.contains(args.type) && device == "cpu"
        let unsized = unsizedHere(params)
        let status = jsString(model["status"])
        let verdictMatches: Bool
        if !params["measured"].isTrue || cpu {
            verdictMatches = status == "unknown"
        } else {
            verdictMatches = measuredVerdicts.contains(status) || (unsized && status == "unknown")
        }
        let devices = model["devices"].list
        let pooled = result["pools"].list.reduce(0.0) { $0 + ($1["usedBytes"].number ?? 0) }
        let rows = models.flatMap { $0["devices"].list }.reduce(0.0) { $0 + ($1["usedBytes"].number ?? 0) }
        let checks: [(String, Bool)] = [
            ("oneModelAssessed", models.count == 1),
            ("verdictMatches", verdictMatches),
            ("setFollowsTheModel", ["does-not-fit", status].contains(jsString(result["verdict"]))),
            ("rowsMatchStatus", status == "unknown" ? devices.isEmpty : !devices.isEmpty),
            ("poolsSumRows", pooled == rows),
        ]

        let summary =
            "dep=\(dep), verdict=\(jsString(result["verdict"])), model=\(status), cpu=\(cpu), "
            + "devices=\(json(model["devices"])), pools=\(json(result["pools"])), "
            + "checks={\(checks.map { "\($0.0):\($0.1)" }.joined(separator: ","))}"
        guard checks.allSatisfy(\.1) else { return .fail("Assessment mismatch: \(summary)") }
        return .ok(summary)
    }
}
