plugins {
    id("com.android.library") version "9.5.3"
    id("maven-publish")
}

group = "fun.yunle"
version = findProperty("VERSION_NAME")?.toString()?.takeIf { it.isNotBlank() } ?: "0.1.0"

android {
    namespace = "fun.yunle.updater"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions.unitTests.isIncludeAndroidResources = true

    publishing {
        singleVariant("release") {
            withSourcesJar()
        }
    }
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    implementation("androidx.core:core:1.15.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
}

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                from(components["release"])
                groupId = "fun.yunle"
                artifactId = "updater"
                version = project.version.toString()

                pom {
                    name.set("YunleUpdater Android")
                    description.set("Reusable Android in-app update checker, SHA-256 verifier, and system installer SDK for YunLeFun apps.")
                    url.set("https://github.com/YunLeFun/ylf")
                    licenses {
                        license {
                            name.set("MIT License")
                            url.set("https://opensource.org/licenses/MIT")
                        }
                    }
                }
            }
        }
        repositories {
            maven {
                name = "localRepo"
                url = uri(layout.buildDirectory.dir("maven-repo"))
            }
        }
    }
}
