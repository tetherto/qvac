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

    func assessInvalidSettings(_ params: Value) async throws -> StepResult {
        let dep = jsString(params["dep"])
        let load = fitCandidate(try Resources.loadArgs(try resources.sourceOf(dep)))
        let invalid = params["invalid"].list
        var wrong: [String] = []
        for check in invalid {
            let key = check.object?.keys.first ?? ""
            do {
                _ = try await Wire(worker: worker).send(merged(["type": "assessModelFit", "models": [load]], check))
                wrong.append("\(json(check)) was accepted")
            } catch {
                let message = Wire.message(of: error)
                if !message.contains(key) { wrong.append("\(json(check)) failed with: \(message)") }
            }
        }
        guard wrong.isEmpty else { return .fail("Invalid settings mishandled: \(wrong.joined(separator: "; "))") }
        return .ok("dep=\(dep), refused \(invalid.count) invalid settings")
    }

    func refuseLoad(_ params: Value) async throws -> StepResult {
        let dep = jsString(params["dep"])
        let check = params["check"]
        let args = try Resources.loadArgs(try resources.sourceOf(dep))
        let wire = Wire(worker: worker)
        let answer = try await wire.send(merged(["type": "assessModelFit", "models": [fitCandidate(args)]], check))
        let checks = judgedChecks(answer, merged(defaultFitSettings, check))
        let verdict = jsString(answer["verdict"])
        let summary =
            "dep=\(dep), verdict=\(verdict), pools=\(json(answer["pools"])), "
            + "checks={\(checks.map { "\($0.0):\($0.1)" }.joined(separator: ","))}"
        guard checks.allSatisfy(\.1) else { return .fail("Assessment mismatch: \(summary)") }
        guard verdict == "does-not-fit" else { return .fail("The assessment did not refuse: \(summary)") }

        // A load of a resident model shares it without a fit check.
        await resources.evict(dep)
        var load = fitCandidate(args).object ?? [:]
        load["type"] = "loadModel"
        if let checksum = args.sha256Checksum { load["sha256Checksum"] = .string(checksum) }
        load["modelFit"] = merged(["policy": "refuse"], check)
        do {
            let response = try await wire.send(.object(load))
            if let modelId = response["modelId"].string { resources.adoptTestLoad(modelId) }
            return .fail("The load under refuse was not stopped: \(summary)")
        } catch {
            let code = jsString(Wire.errorBinding(error)["code"])
            let message = Wire.message(of: error)
            let refused = Wire.code("MODEL_FIT_REFUSED").map { String(Int($0)) }
            guard code == refused, message.contains("available") else {
                return .fail("Unexpected load error: \(code): \(message)")
            }
            return .ok("\(summary), refused: \(message)")
        }
    }
}

private let defaultFitSettings: Value = ["strategy": "use-free-memory"]
private let gib = 1_073_741_824.0

private func fitCandidate(_ args: Resources.LoadArgs) -> Value {
    Value.object(["modelSrc": .string(args.src), "modelType": .string(args.type), "modelConfig": args.config ?? .null])
        .compacted()
}

private func merged(_ base: Value, _ extra: Value) -> Value {
    .object((base.object ?? [:]).merging(extra.object ?? [:]) { _, new in new })
}

/// The pool's reserve, `reserveBytes` or the smaller of 1 GiB and 10% of its figure, and the limit that leaves.
private func expectedLimit(_ pool: Value, _ settings: Value) -> (reserve: Double?, limit: Double?) {
    let useFree = hostOs == "ios" || jsString(settings["strategy"]) == "use-free-memory"
    guard let base = pool[useFree ? "freeBytes" : "totalBytes"].number else { return (nil, nil) }
    let reserve = settings["reserveBytes"].number ?? min(gib, (base * 0.1).rounded(.down))
    return (reserve, max(0, base - reserve))
}

private func expectedVerdict(_ answer: Value) -> String {
    let pools = answer["pools"].list
    let short = pools.contains { pool in
        guard let limit = pool["limitBytes"].number else { return false }
        return (pool["usedBytes"].number ?? 0) > limit
    }
    if short { return "does-not-fit" }
    let unmeasured =
        pools.isEmpty || answer["models"].list.contains { jsString($0["status"]) == "unknown" }
        || pools.contains { $0["limitBytes"].number == nil }
    return unmeasured ? "unknown" : "fits"
}

private func judgedChecks(_ answer: Value, _ settings: Value) -> [(String, Bool)] {
    let reported = answer["settings"]
    return [
        (
            "settingsReported",
            jsString(reported["strategy"]) == jsString(settings["strategy"])
                && reported["reserveBytes"].number == settings["reserveBytes"].number
        ),
        (
            "availableFollowsSettings",
            answer["pools"].list.allSatisfy { pool in
                let expected = expectedLimit(pool, reported)
                return pool["reserveBytes"].number == expected.reserve
                    && pool["limitBytes"].number == expected.limit
            }
        ),
        ("verdictFollowsPools", jsString(answer["verdict"]) == expectedVerdict(answer)),
    ]
}
