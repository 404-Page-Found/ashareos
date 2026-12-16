"use strict";
// Points the hero button at the installer matching the visitor's OS and
// architecture, and fills the install section with links to every installer
// of the latest release. Detection runs entirely in the browser; nothing is
// sent anywhere. When the platform cannot be detected, the hero button keeps
// its default behaviour of scrolling to the install section, and when the
// latest release cannot be resolved every link opens the latest release page.
(function () {
  var link = document.getElementById("hero-download");
  var label = document.getElementById("hero-download-label");
  if (!link || !label) return;

  var RELEASES = "https://github.com/404-Page-Found/ashareos/releases";
  var LATEST_RELEASE_API =
    "https://api.github.com/repos/404-Page-Found/ashareos/releases/latest";
  var LATEST_PAGE = RELEASES + "/latest";

  // Asset filenames embed the version, so no version is hardcoded here. The
  // page resolves the latest release at load time; until that lookup lands
  // (or if it fails) every link opens the latest release page.
  function packages(tag) {
    var version = tag.slice(1);
    var prefix = "AShareOS-" + version + "-";
    return {
      "dl-win-x64": prefix + "win-x64.exe",
      "dl-win-portable": prefix + "portable-x64.exe",
      "dl-mac-arm64": prefix + "mac-arm64.dmg",
      "dl-mac-x64": prefix + "mac-x64.dmg",
      "dl-mac-arm64-zip": prefix + "mac-arm64.zip",
      "dl-mac-x64-zip": prefix + "mac-x64.zip",
      "dl-linux-deb": prefix + "linux-amd64.deb",
      "dl-linux-appimage": prefix + "linux-x86_64.AppImage",
    };
  }

  function assetUrl(tag, file) {
    return RELEASES + "/download/" + tag + "/" + file;
  }

  // The resolved tag is cached briefly so repeat views don't spend the
  // visitor's unauthenticated API quota (60 requests/hour per IP).
  var TAG_CACHE_KEY = "ashareos-latest-release-tag";
  var TAG_CACHE_MS = 60 * 60 * 1000;

  function readCachedTag() {
    try {
      var entry = JSON.parse(window.localStorage.getItem(TAG_CACHE_KEY));
      if (
        entry &&
        /^v\d+\.\d+\.\d+$/.test(entry.tag) &&
        Date.now() - entry.at < TAG_CACHE_MS
      ) {
        return entry.tag;
      }
    } catch (error) {
      // Storage can be unavailable (private mode); fall through to the API.
    }
    return null;
  }

  // Resolves the newest published release through GitHub's public API. Any
  // failure keeps the links on the latest release page. The release is used
  // as soon as at least one known installer is attached; links whose asset
  // is missing (still uploading, or dropped from a later release) are hidden
  // one by one instead of failing the whole page. The tag is only cached
  // once every known installer is present, so a partially attached release
  // is re-checked on the next view. Installers added under new names in a
  // later release are ignored until the page learns them.
  function fetchLatestRelease(done) {
    var cached = readCachedTag();
    if (cached) return done({ tag: cached, names: null });
    if (!window.fetch) return done(null);
    fetch(LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
    }).then(
      function (response) {
        if (!response.ok) return done(null);
        response.json().then(
          function (data) {
            var tag = data && data.tag_name;
            if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) {
              return done(null);
            }
            var files = packages(tag);
            var assets = Array.isArray(data.assets) ? data.assets : [];
            var names = {};
            for (var i = 0; i < assets.length; i++) {
              names[assets[i] && assets[i].name] = true;
            }
            var matched = 0;
            for (var id in files) {
              if (names[files[id]]) matched++;
            }
            if (matched === 0) return done(null);
            if (matched === Object.keys(files).length) {
              try {
                window.localStorage.setItem(
                  TAG_CACHE_KEY,
                  JSON.stringify({ tag: tag, at: Date.now() }),
                );
              } catch (error) {
                // Caching is best-effort; the resolved tag still applies.
              }
            }
            done({ tag: tag, names: names });
          },
          function () {
            done(null);
          },
        );
      },
      function () {
        done(null);
      },
    );
  }

  function hasAsset(release, file) {
    // A cached tag was only stored once every installer existed, so a null
    // asset map means everything is present.
    return !release.names || release.names[file] === true;
  }

  // Points the install-section links at the resolved release. A link whose
  // asset is missing from the release is hidden rather than left pointing
  // at a 404.
  function updateInstallCards(release) {
    var files = packages(release.tag);
    for (var id in files) {
      var anchor = document.getElementById(id);
      if (!anchor) continue;
      if (!hasAsset(release, files[id])) {
        anchor.style.display = "none";
        continue;
      }
      anchor.href = assetUrl(release.tag, files[id]);
      var code = anchor.parentNode
        ? anchor.parentNode.querySelector("code")
        : null;
      if (code) code.textContent = files[id];
    }
    var version = document.getElementById("install-version");
    if (version) version.textContent = release.tag;
  }

  function detectOS() {
    var platform =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      "";
    var ua = navigator.userAgent || "";
    if (/iphone|ipad|ipod|android/i.test(ua)) return null;
    if (/windows/i.test(platform) || /windows/i.test(ua)) return "windows";
    if (/mac/i.test(platform) || /macintosh|mac os x/i.test(ua)) {
      // iPadOS reports a Macintosh platform; leave tablets on the fallback.
      if (navigator.maxTouchPoints > 2) return null;
      return "macos";
    }
    if (/linux/i.test(platform) || /linux/i.test(ua)) return "linux";
    return null;
  }

  function detectArm64(done) {
    if (
      navigator.userAgentData &&
      navigator.userAgentData.getHighEntropyValues
    ) {
      navigator.userAgentData.getHighEntropyValues(["architecture"]).then(
        function (values) {
          if (values.architecture === "arm") return done(true);
          if (values.architecture === "x86") return done(false);
          done(null);
        },
        function () {
          done(null);
        },
      );
      return;
    }
    done(null);
  }

  function isAppleSilicon() {
    // macOS user agents always claim "Intel", even on Apple Silicon, so the
    // WebGL renderer string is the only script-visible hint at the real chip.
    try {
      var canvas = document.createElement("canvas");
      var gl =
        canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (!gl) return null;
      var info = gl.getExtension("WEBGL_debug_renderer_info");
      var renderer = info
        ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      if (!renderer) return null;
      if (/apple/i.test(renderer)) return true;
      if (/intel|amd|radeon|nvidia/i.test(renderer)) return false;
      return null;
    } catch (error) {
      return null;
    }
  }

  function apply(href, text) {
    link.href = href;
    label.textContent = text;
  }

  function applyHero(release, os, arm64) {
    if (!release) {
      // The release could not be resolved; send the visitor to the release
      // page rather than leave a dead button.
      apply(LATEST_PAGE, "下载最新版本");
      return;
    }
    var tag = release.tag;
    var files = packages(tag);
    if (os === "windows") {
      if (!hasAsset(release, files["dl-win-x64"])) {
        apply(LATEST_PAGE, "下载最新版本");
        return;
      }
      apply(assetUrl(tag, files["dl-win-x64"]), "下载 Windows 安装包");
    } else if (os === "macos") {
      if (arm64 === null) arm64 = isAppleSilicon();
      if (arm64 === null) arm64 = true; // Macs sold since late 2020 are Apple Silicon.
      var wanted = arm64 ? "dl-mac-arm64" : "dl-mac-x64";
      var other = arm64 ? "dl-mac-x64" : "dl-mac-arm64";
      if (!hasAsset(release, files[wanted]) && hasAsset(release, files[other])) {
        wanted = other; // Only the other architecture was published.
      }
      if (!hasAsset(release, files[wanted])) {
        apply(LATEST_PAGE, "下载最新版本");
        return;
      }
      if (wanted === "dl-mac-arm64") {
        apply(assetUrl(tag, files[wanted]), "下载 macOS 版（Apple 芯片）");
      } else {
        apply(assetUrl(tag, files[wanted]), "下载 macOS 版（Intel）");
      }
    } else if (os === "linux") {
      // .deb first, AppImage when the .deb is absent.
      var linuxPick = hasAsset(release, files["dl-linux-deb"])
        ? "dl-linux-deb"
        : hasAsset(release, files["dl-linux-appimage"])
          ? "dl-linux-appimage"
          : null;
      if (!linuxPick) {
        apply(LATEST_PAGE, "下载最新版本");
        return;
      }
      if (linuxPick === "dl-linux-deb") {
        apply(assetUrl(tag, files[linuxPick]), "下载 Linux 版（.deb）");
      } else {
        apply(assetUrl(tag, files[linuxPick]), "下载 Linux 版（AppImage）");
      }
    }
    // Unknown or mobile: keep the default scroll-to-section behaviour.
  }

  var os = detectOS();
  fetchLatestRelease(function (release) {
    if (!release) {
      if (os) applyHero(null, os, null);
      return;
    }
    updateInstallCards(release);
    if (os === "macos") {
      detectArm64(function (arm64) {
        applyHero(release, os, arm64);
      });
    } else if (os) {
      applyHero(release, os, null);
    }
  });
})();
