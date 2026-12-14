import Testing
@testable import QvacSDK

@Suite struct AppNameTests {
    @Test func takesTheEnvironmentFirst() {
        let name = QvacClient.appName(
            environment: ["QVAC_APP_NAME": "  notes  "], bundleIdentifier: "com.example.notes", processName: "Notes")
        #expect(name == "notes")
    }

    @Test func takesTheBundleIdentifierWithoutTheEnvironment() {
        let name = QvacClient.appName(
            environment: ["QVAC_APP_NAME": " "], bundleIdentifier: "com.example.notes", processName: "Notes")
        #expect(name == "com.example.notes")
    }

    @Test func takesTheProcessNameWithoutABundle() {
        let name = QvacClient.appName(environment: [:], bundleIdentifier: nil, processName: "notes-tool")
        #expect(name == "notes-tool")
    }

    @Test func fillsInAMissingAppName() {
        let config = QvacClient.withAppName(["cacheDirectory": .string("/models")], "com.example.notes")
        #expect(config == ["cacheDirectory": .string("/models"), "appName": .string("com.example.notes")])
    }

    @Test func keepsAnAppNameTheConfigSets() {
        let config = QvacClient.withAppName(["appName": .string("shared")], "com.example.notes")
        #expect(config == ["appName": .string("shared")])
    }
}
