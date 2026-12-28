import javax.xml.parsers.DocumentBuilderFactory

plugins {
    id("com.android.library") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0"
    id("maven-publish")
}

group = "fun.yunle"
version = findProperty("VERSION_NAME")?.toString()?.takeIf { it.isNotBlank() } ?: "0.1.0"

android {
    namespace = "fun.yunle.support"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig { minSdk = 26 }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions.unitTests.isIncludeAndroidResources = true
    publishing { singleVariant("release") { withSourcesJar() } }
}

// Keep the published Apple bundle and the existing catalog URL as the source of truth.
abstract class GenerateSupportResources : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val source: DirectoryProperty

    @get:OutputDirectory abstract val assets: DirectoryProperty
    @get:OutputDirectory abstract val res: DirectoryProperty

    @TaskAction
    fun generate() {
        val input = source.get().asFile
        val bundle = assets.get().dir("yunle-support").asFile
        bundle.deleteRecursively()
        bundle.mkdirs()
        for (file in input.listFiles().orEmpty()) {
            if (file.name in listOf("recommendations.json", "social.json") ||
                (file.name.startsWith("product-") && file.extension == "png")
            ) {
                file.copyTo(bundle.resolve(file.name))
            }
        }

        // The four shared monochrome marks each consist of one untransformed path.
        val drawable = res.get().dir("drawable").asFile.apply { mkdirs() }
        val parser = DocumentBuilderFactory.newInstance().apply {
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }.newDocumentBuilder()
        for (id in listOf("wechat", "github", "x", "bilibili")) {
            val svg = input.resolve("BrandAssets.xcassets/support-$id.imageset/icon.svg")
            val root = parser.parse(svg).documentElement
            val viewBox = root.getAttribute("viewBox").split(' ').map(String::toInt)
            val paths = root.getElementsByTagName("path")
            check(viewBox.size == 4 && viewBox.take(2) == listOf(0, 0) && paths.length == 1 &&
                !svg.readText().contains("transform=")) { "Unsupported brand SVG: $id" }
            val path = paths.item(0).attributes.getNamedItem("d").nodeValue
            val width = viewBox[2]
            val height = viewBox[3]
            drawable.resolve("ylf_support_$id.xml").writeText(
                """
                <vector xmlns:android="http://schemas.android.com/apk/res/android"
                    android:width="${width}dp" android:height="${height}dp"
                    android:viewportWidth="$width" android:viewportHeight="$height">
                    <path android:fillColor="#FF000000" android:pathData="$path" />
                </vector>
                """.trimIndent(),
            )
        }
    }
}

androidComponents.onVariants { variant ->
    val supportResources = tasks.register<GenerateSupportResources>("generate${variant.name.replaceFirstChar { it.uppercase() }}SupportResources") {
        source.set(rootProject.layout.projectDirectory.dir("../apple-support/Sources/YunleSupportUI/Resources"))
    }
    variant.sources.assets?.addGeneratedSourceDirectory(supportResources, GenerateSupportResources::assets)
    variant.sources.res?.addGeneratedSourceDirectory(supportResources, GenerateSupportResources::res)
}

dependencies {
    api(platform("androidx.compose:compose-bom:2026.12.00"))
    api("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.foundation:foundation")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
}

afterEvaluate {
    publishing {
        publications {
            create<MavenPublication>("release") {
                from(components["release"])
                artifactId = "support-ui"
                pom {
                    name.set("Yunle Support UI for Android")
                    description.set("Compose product recommendations and social actions for YunLeFun apps.")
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
