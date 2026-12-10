package io.tether.qvac.sdk.jvm

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class DefaultAppNameTest {
    @Test
    fun aJarIsNamedAfterItsFile() {
        assertEquals("my-app", JvmBareKitTransport.defaultAppName(null, "/opt/apps/my-app.jar --port 1"))
    }

    @Test
    fun aJarPathWithSpacesIsNamedAfterItsFile() {
        assertEquals(
            "my-app",
            JvmBareKitTransport.defaultAppName(null, "C:\\Program Files\\My App\\my-app.jar --port 1"),
        )
    }

    @Test
    fun aJarNameWithSpacesIsNamedAfterItsFile() {
        assertEquals(
            "My App",
            JvmBareKitTransport.defaultAppName(null, "My App.jar --port 1") { it == "My App.jar" },
        )
    }

    @Test
    fun aMainClassWithAJarArgumentIsNamedAfterTheClass() {
        assertEquals(
            "com.example.Main",
            JvmBareKitTransport.defaultAppName(null, "com.example.Main input.jar") { false },
        )
    }

    @Test
    fun aMainClassIsNamedAfterTheClass() {
        assertEquals("com.example.Main", JvmBareKitTransport.defaultAppName(null, "com.example.Main a b"))
    }

    @Test
    fun theEnvironmentWins() {
        assertEquals("tool", JvmBareKitTransport.defaultAppName(" tool ", "com.example.Main"))
    }

    @Test
    fun noLaunchCommandGivesNoName() {
        assertNull(JvmBareKitTransport.defaultAppName(null, null))
        assertNull(JvmBareKitTransport.defaultAppName("", " "))
    }

    @Test
    fun aConfiguredNameIsKept() {
        val config = JsonObject(mapOf("appName" to JsonPrimitive("mine")))
        assertEquals(config, JvmBareKitTransport.withDefaultAppName(config, "other"))
        assertEquals(
            JsonObject(mapOf("appName" to JsonPrimitive("other"))),
            JvmBareKitTransport.withDefaultAppName(JsonObject(emptyMap()), "other"),
        )
    }
}
