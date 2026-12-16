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
  // failure keeps the links on the latest release page.
  function fetchLatestTag(done) {
    var cached = readCachedTag();
    if (cached) return done(cached);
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
            // A release can be published before its assets finish attaching;
            // only accept the tag once every installer exists.
            var files = packages(tag);
            var assets = Array.isArray(data.assets) ? data.assets : [];
            var names = {};
            for (var i = 0; i < assets.length; i++) {
              names[assets[i] && assets[i].name] = true;
            }
            for (var id in files) {
              if (!names[files[id]]) return done(null);
            }
            try {
              window.localStorage.setItem(
                TAG_CACHE_KEY,
                JSON.stringify({ tag: tag, at: Date.now() }),
              );
            } catch (error) {
              // Caching is best-effort; the resolved tag still applies.
            }
            done(tag);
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

  // Points the install-section links at the resolved release: each download
  // link and the filename shown under it.
  function updateInstallCards(tag) {
    var files = packages(tag);
    for (var id in files) {
      var anchor = document.getElementById(id);
      if (!anchor) continue;
      anchor.href = assetUrl(tag, files[id]);
      var code = anchor.parentNode
        ? anchor.parentNode.querySelector("code")
        : null;
      if (code) code.textContent = files[id];
    }
    var version = document.getElementById("install-version");
    if (version) version.textContent = tag;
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

  function applyHero(tag, os, arm64) {
    if (!tag) {
      // The release could not be resolved; send the visitor to the release
      // page rather than leave a dead button.
      apply(LATEST_PAGE, "下载最新版本");
      return;
    }
    var files = packages(tag);
    if (os === "windows") {
      apply(assetUrl(tag, files["dl-win-x64"]), "下载 Windows 安装包");
    } else if (os === "macos") {
      if (arm64 === null) arm64 = isAppleSilicon();
      if (arm64 === null) arm64 = true; // Macs sold since late 2020 are Apple Silicon.
      if (arm64) {
        apply(
          assetUrl(tag, files["dl-mac-arm64"]),
          "下载 macOS 版（Apple 芯片）",
        );
      } else {
        apply(assetUrl(tag, files["dl-mac-x64"]), "下载 macOS 版（Intel）");
      }
    } else if (os === "linux") {
      apply(assetUrl(tag, files["dl-linux-deb"]), "下载 Linux 版（.deb）");
    }
    // Unknown or mobile: keep the default scroll-to-section behaviour.
  }

  var os = detectOS();
  fetchLatestTag(function (tag) {
    if (!tag) {
      if (os) applyHero(null, os, null);
      return;
    }
    updateInstallCards(tag);
    if (os === "macos") {
      detectArm64(function (arm64) {
        applyHero(tag, os, arm64);
      });
    } else if (os) {
      applyHero(tag, os, null);
    }
  });
})();
