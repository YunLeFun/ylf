plugins {
    id("com.android.library") version "9.5.1"
    id("maven-publish")
}

group = "fun.yunle"
version = findProperty("VERSION_NAME")?.toString()?.takeIf { it.isNotBlank() } ?: "0.2.0"

android {
    namespace = "fun.yunle.auth"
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
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("androidx.browser:browser:1.8.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                from(components["release"])
                groupId = "fun.yunle"
                artifactId = "auth"
                version = project.version.toString()

                pom {
                    name.set("YunleAuth Android")
                    description.set("YunLeFun OAuth 2.0 Authorization Code + PKCE native authentication SDK for Android.")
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
