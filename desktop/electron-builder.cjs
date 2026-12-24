module.exports = {
  appId: "com.webhelper.tokenmanager",
  productName: "Web Helper 管理台",
  directories: { output: "release", buildResources: "resources" },
  files: ["main.cjs", "server.cjs", "proxies.cjs", "web/**/*", "package.json"],
  asar: true,
  npmRebuild: false,
  artifactName: "WebHelper-Desktop-${version}-${os}-${arch}.${ext}",
  mac: {
    target: [{ target: "dmg", arch: ["arm64", "x64"] }],
    category: "public.app-category.games",
    icon: "resources/icon.icns",
    identity: null,
  },
  win: {
    target: [{ target: "nsis", arch: ["x64", "ia32"] }],
    icon: "resources/icon.ico",
  },
  nsis: {
    artifactName: "WebHelper-Desktop-${version}-windows-setup.${ext}",
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    installerLanguages: ["zh_CN", "en_US"],
    shortcutName: "Web Helper 管理台",
  },
};
