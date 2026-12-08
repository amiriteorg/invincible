// The widgets' and the share extension's own privacy manifests (plugin.cjs adds them): React Native writes only the app's.
// Widgets: App Group user defaults (1C8F.1). Share extension: App Group user defaults (1C8F.1) and the creation dates
// of its folders in the App Group container, to clear day-old ones (C617.1).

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
