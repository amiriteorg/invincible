// The widgets' and the share extension's own privacy manifests, which fork/mobile/plugin.cjs puts in each extension. React
// Native's aggregation writes the app's alone (its application targets), so each extension declares the required-reason
// APIs its own code calls, and no more (NSPrivacyAccessedAPIType's reference):
// - ExpoWidgetsTarget: expo-widgets' WidgetsStorage keeps the widgets' data in the App Group's user defaults (1C8F.1).
// - expo-sharing-extension: ShareIntoViewController hands what is shared to the app in the App Group's user defaults
//   (1C8F.1), and ShareIntoFileStore reads its folders' creation dates in the App Group's container to clear the day-old
//   ones (C617.1).

const EXTENSION_PRIVACY = {
  ExpoWidgetsTarget: { NSPrivacyAccessedAPICategoryUserDefaults: ["1C8F.1"] },
  "expo-sharing-extension": {
    NSPrivacyAccessedAPICategoryUserDefaults: ["1C8F.1"],
    NSPrivacyAccessedAPICategoryFileTimestamp: ["C617.1"],
  },
};

/** A manifest that tracks no one and collects nothing, with these reasons ({ category: [reason] }), as a property list. */
function privacyManifestXml(reasons) {
  const types = Object.entries(reasons).flatMap(([category, codes]) => [
    "\t\t<dict>",
    "\t\t\t<key>NSPrivacyAccessedAPIType</key>",
    `\t\t\t<string>${category}</string>`,
    "\t\t\t<key>NSPrivacyAccessedAPITypeReasons</key>",
    "\t\t\t<array>",
    ...codes.map((code) => `\t\t\t\t<string>${code}</string>`),
    "\t\t\t</array>",
    "\t\t</dict>",
  ]);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>NSPrivacyAccessedAPITypes</key>",
    "\t<array>",
    ...types,
    "\t</array>",
    "\t<key>NSPrivacyCollectedDataTypes</key>",
    "\t<array/>",
    "\t<key>NSPrivacyTracking</key>",
    "\t<false/>",
    "\t<key>NSPrivacyTrackingDomains</key>",
    "\t<array/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

exports.EXTENSION_PRIVACY = EXTENSION_PRIVACY;
exports.privacyManifestXml = privacyManifestXml;
