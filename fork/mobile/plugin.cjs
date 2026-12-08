// The last word on the generated native projects (first in the plugins list: Expo runs the first one's changes last).
const fs = require("node:fs");
const path = require("node:path");
// (Expo's own CLI finds it from here; the script Xcode runs for the app's manifest doesn't.)
const {
  AndroidConfig,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withStringsXml,
  withXcodeProject,
} = require(
  require.resolve("expo/config-plugins", {
    paths: [path.resolve(__dirname, "../../apps/mobile")],
  }),
);
const { DISPLAY_NAME } = require("../ids.ts");
const { EXTENSION_PRIVACY, privacyManifestXml } = require("./privacy.cjs");

/** Android's launcher shows `app_name`, which Expo takes from `name`: the shown name (fork/ids.ts), `name` the project's. */
function withLauncherName(config) {
  return withStringsXml(config, (cfg) => {
    cfg.modResults = AndroidConfig.Strings.setStringItem(
      [AndroidConfig.Resources.buildResourceItem({ name: "app_name", value: DISPLAY_NAME })],
      cfg.modResults,
    );
    return cfg;
  });
}

/** What only a developer's build talks to, and the app's own schemes as its links. */
function withoutDeveloperKeys(config) {
  return withInfoPlist(config, (cfg) => {
    delete cfg.modResults.NSBonjourServices;
    cfg.modResults.CFBundleURLTypes = [
      {
        CFBundleURLName: `${cfg.ios.bundleIdentifier}.links`,
        CFBundleURLSchemes: [].concat(cfg.scheme),
      },
    ];
    return cfg;
  });
}

/** TestFlight's builds are told by Apple's production service, whoever signs them: more than one plugin says otherwise. */
function withProductionPush(config) {
  if (config.extra?.appVariant !== "production") return config;
  return withEntitlementsPlist(config, (cfg) => {
    cfg.modResults["aps-environment"] = "production";
    return cfg;
  });
}

/** The share extension opens the app by one scheme: it reads a string, and Expo writes the list a config has. */
function withOneShareScheme(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const plist = path.join(
        cfg.modRequest.platformProjectRoot,
        "expo-sharing-extension",
        "Info.plist",
      );
      const list = /(<key>MainTargetUrlScheme<\/key>\s*)<array>[\s\S]*?<\/array>/;
      const text = fs.readFileSync(plist, "utf8");
      if (!list.test(text) && !/<key>MainTargetUrlScheme<\/key>\s*<string>/.test(text))
        throw new Error(`no MainTargetUrlScheme in ${plist}`);
      fs.writeFileSync(plist, text.replace(list, `$1<string>${[].concat(cfg.scheme)[0]}</string>`));
      return cfg;
    },
  ]);
}

/** Upstream's widgets and Live Activity draw T3's mark, which its withWidgetLogoAsset.cjs copies in; the I-beam takes its place. */
const WIDGET_MARK = ["ExpoWidgetsTarget", "Assets.xcassets", "T3Mark.imageset", "T3Mark.svg"];
function withWidgetMark(config) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const mark = path.join(cfg.modRequest.platformProjectRoot, ...WIDGET_MARK);
      if (fs.existsSync(mark)) fs.copyFileSync(path.join(__dirname, "icon", "widget.svg"), mark);
      return cfg;
    },
  ]);
}

/**
 * Each extension's own privacy manifest (privacy.cjs), in its folder and in its own target's resources phase, by hand:
 * the xcode package's helpers put a file in the first phase called "Resources" when the target's isn't (the share
 * extension's is "Embed Foundation Extensions"), which is the app's. A file reference of its own (Xcode 27.2 refuses one two
 * groups share), and a resources phase where the target has none (the widgets'). An Xcode project mod: it runs after the
 * dangerous mods that make and wipe the extensions' folders.
 */
function withExtensionPrivacy(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const objects = project.hash.project.objects;
    const unquoted = (value) => String(value ?? "").replace(/^"|"$/g, "");
    const { firstProject } = project.getFirstProject();
    const mainGroup = project.getPBXGroupByKey(firstProject.mainGroup);
    const name = "PrivacyInfo.xcprivacy";
    for (const [target, reasons] of Object.entries(EXTENSION_PRIVACY)) {
      const uuid = Object.keys(objects.PBXNativeTarget).find(
        (key) =>
          !key.endsWith("_comment") && unquoted(objects.PBXNativeTarget[key].name) === target,
      );
      const group = mainGroup.children
        .map(({ value }) => objects.PBXGroup[value])
        .find((one) => one && unquoted(one.path) === target);
      if (!uuid || !group)
        throw new Error(`no ${target} target and group for its privacy manifest`);
      const folder = path.join(cfg.modRequest.platformProjectRoot, target);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, name), privacyManifestXml(reasons));
      if (group.children.some(({ comment }) => comment === name)) continue;
      objects.PBXResourcesBuildPhase ??= {};
      let phase = objects.PBXNativeTarget[uuid].buildPhases
        .map(({ value }) => objects.PBXResourcesBuildPhase[value])
        .find(Boolean);
      if (!phase) {
        const phaseId = project.generateUuid();
        phase = {
          isa: "PBXResourcesBuildPhase",
          buildActionMask: 2147483647,
          files: [],
          runOnlyForDeploymentPostprocessing: 0,
        };
        objects.PBXResourcesBuildPhase[phaseId] = phase;
        objects.PBXResourcesBuildPhase[`${phaseId}_comment`] = "Resources";
        objects.PBXNativeTarget[uuid].buildPhases.push({ value: phaseId, comment: "Resources" });
      }
      const fileRef = project.generateUuid();
      const buildFile = project.generateUuid();
      objects.PBXFileReference[fileRef] = {
        isa: "PBXFileReference",
        lastKnownFileType: "text.xml",
        path: name,
        sourceTree: '"<group>"',
      };
      objects.PBXFileReference[`${fileRef}_comment`] = name;
      objects.PBXBuildFile[buildFile] = { isa: "PBXBuildFile", fileRef, fileRef_comment: name };
      objects.PBXBuildFile[`${buildFile}_comment`] = `${name} in Resources`;
      phase.files.push({ value: buildFile, comment: `${name} in Resources` });
      group.children.push({ value: fileRef, comment: name });
    }
    return cfg;
  });
}

module.exports = (config) => {
  const own = withLauncherName(withProductionPush(withoutDeveloperKeys(config)));
  return own.extra?.noGroup ? own : withExtensionPrivacy(withWidgetMark(withOneShareScheme(own)));
};
