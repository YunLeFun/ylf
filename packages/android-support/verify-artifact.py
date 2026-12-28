"""Check the actual Maven package against the resources consumed by SwiftPM."""

import io
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile


here = Path(__file__).resolve().parent
shared = here.parent / "apple-support/Sources/YunleSupportUI/Resources"
repo = here / "support-ui/build/maven-repo/fun/yunle/support-ui"
version = ET.parse(repo / "maven-metadata.xml").findtext("versioning/release")
assert version
artifact = repo / version / f"support-ui-{version}.aar"
with zipfile.ZipFile(artifact) as aar:
    for asset in ["recommendations.json", "social.json"]:
        assert aar.read("assets/yunle-support/" + asset) == (shared / asset).read_bytes(), asset
    catalog = json.loads((shared / "recommendations.json").read_text())
    for entry in catalog["items"]:
        name = "product-" + entry["id"] + ".png"
        if (shared / name).exists():
            assert aar.read("assets/yunle-support/" + name) == (shared / name).read_bytes(), name
    for brand in ["wechat", "github", "x", "bilibili"]:
        svg = shared / "BrandAssets.xcassets" / f"support-{brand}.imageset" / "icon.svg"
        original = ET.parse(svg).find(".//{*}path")
        vector = ET.fromstring(aar.read(f"res/drawable/ylf_support_{brand}.xml"))
        assert vector.find("path").get("{http://schemas.android.com/apk/res/android}pathData") == original.get("d"), brand
    with zipfile.ZipFile(io.BytesIO(aar.read("classes.jar"))) as jar:
        api = jar.read("fun/yunle/support/SupportSectionsKt.class")
        assert b"SupportAppsSection" in api and b"SupportSocialSection" in api
    assert b"REQUEST_INSTALL_PACKAGES" not in aar.read("AndroidManifest.xml")
print(f"Verified {artifact.name} against the Apple resources")
