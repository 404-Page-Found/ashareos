"use strict";
// Points the hero button at the installer matching the visitor's OS and
// architecture, and fills the install section from the latest release's
// actual assets. Detection runs entirely in the browser; nothing is sent
// anywhere. A direct download only happens when the OS and architecture are
// detected unambiguously and the matching installer exists; anything
// ambiguous, unsupported or missing sends the visitor to the install
// section to choose, never to a different architecture or package type.
(function () {
  var link = document.getElementById("hero-download");
  var label = document.getElementById("hero-download-label");
  if (!link || !label) return;

  var RELEASES = "https://github.com/404-Page-Found/ashareos/releases";
  var LATEST_RELEASE_API =
    "https://api.github.com/repos/404-Page-Found/ashareos/releases/latest";
  var LATEST_PAGE = RELEASES + "/latest";

  // Official installer artifacts, by platform card. Only files matching one
  // of these patterns are treated as installers; update metadata such as
  // latest*.yml and *.blockmap never matches, and anything else in the
  // release is left to the release page.
  var CARDS = [
    {
      list: "dl-list-windows",
      match: /AShareOS-.+-(win|portable)-[^/]+\.exe$/,
      // Known installers, in display order; a known one missing from the
      // release is shown as unavailable, and matching extras (such as a
      // future ARM64 build) are appended automatically.
      known: ["win-x64.exe", "portable-x64.exe"],
    },
    {
      list: "dl-list-macos",
      match: /AShareOS-.+-mac-[^/]+\.(dmg|zip)$/,
      known: ["mac-arm64.dmg", "mac-x64.dmg", "mac-arm64.zip", "mac-x64.zip"],
    },
    {
      list: "dl-list-linux",
      match: /AShareOS-.+-linux-[^/]+\.(deb|rpm|AppImage)$/,
      known: ["linux-amd64.deb", "linux-x86_64.AppImage"],
    },
  ];

  // Asset names embed the version without the tag's leading "v".
  function prefixFor(tag) {
    return "AShareOS-" + tag.slice(1) + "-";
  }

  function assetUrl(tag, file) {
    return RELEASES + "/download/" + tag + "/" + file;
  }

  // The resolved tag is cached briefly so repeat views don't spend the
  // visitor's unauthenticated API quota (60 requests/hour per IP). It is
  // only cached once every known installer is attached, so a release that
  // is still uploading is re-checked on the next view.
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
  // failure keeps the static fallback content (links to the release page).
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
            var prefix = prefixFor(tag);
            var assets = Array.isArray(data.assets) ? data.assets : [];
            var names = {};
            var matched = 0;
            var knownTotal = 0;
            var knownPresent = 0;
            for (var i = 0; i < assets.length; i++) {
              var name = assets[i] && assets[i].name;
              if (typeof name !== "string") continue;
              names[name] = true;
              if (name.indexOf(prefix) === 0) matched++;
            }
            if (matched === 0) return done(null);
            for (var c = 0; c < CARDS.length; c++) {
              for (var k = 0; k < CARDS[c].known.length; k++) {
                knownTotal++;
                if (names[prefix + CARDS[c].known[k]]) knownPresent++;
              }
            }
            if (knownPresent === knownTotal) {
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
    // A cached tag was only stored once every known installer existed, so a
    // null asset map means everything is present.
    return !release.names || release.names[file] === true;
  }

  // Turns an installer filename suffix (after "AShareOS-<version>-") into a
  // Chinese label: platform-independent tokens only, the card gives the OS.
  function labelFor(suffix) {
    var arch = /arm64|aarch64/i.test(suffix)
      ? "ARM64"
      : /x64|x86_64|amd64/i.test(suffix)
        ? "x64"
        : null;
    if (/^portable-/.test(suffix)) {
      return arch ? "便携版（" + arch + "）" : "便携版";
    }
    if (/^win-/.test(suffix)) {
      return arch ? "安装版（" + arch + "）" : "安装版";
    }
    if (/^mac-/.test(suffix)) {
      var chip = /arm64/i.test(suffix)
        ? "Apple 芯片"
        : /x64/i.test(suffix)
          ? "Intel"
          : null;
      var ext = /\.zip$/i.test(suffix) ? ".zip" : ".dmg";
      return chip ? chip + "（" + ext + "）" : ext;
    }
    if (/\.deb$/i.test(suffix)) {
      return arch ? ".deb（Debian / Ubuntu，" + arch + "）" : ".deb（Debian / Ubuntu）";
    }
    if (/\.rpm$/i.test(suffix)) {
      return arch ? ".rpm（Fedora / openSUSE，" + arch + "）" : ".rpm（Fedora / openSUSE）";
    }
    if (/\.AppImage$/i.test(suffix)) {
      return arch ? "AppImage（" + arch + "）" : "AppImage";
    }
    return suffix;
  }

  // Fills one platform card from the release assets: known installers in
  // their fixed order (missing ones shown as unavailable), then any other
  // matching installer the release added under a new name.
  function updateCard(card, release) {
    var list = document.getElementById(card.list);
    if (!list) return;
    var prefix = prefixFor(release.tag);
    list.textContent = "";
    var seen = {};
    var extras = [];
    if (release.names) {
      for (var name in release.names) {
        if (card.match.test(name) && name.indexOf(prefix) === 0) {
          extras.push(name.slice(prefix.length));
        }
      }
      extras.sort();
    }
    function addRow(suffix, present) {
      if (seen[suffix]) return;
      seen[suffix] = true;
      var row = document.createElement("div");
      if (present) {
        var anchor = document.createElement("a");
        anchor.href = assetUrl(release.tag, prefix + suffix);
        anchor.textContent = labelFor(suffix);
        row.appendChild(anchor);
      } else {
        var span = document.createElement("span");
        span.className = "dl-missing";
        span.textContent = labelFor(suffix) + "（暂缺）";
        row.appendChild(span);
      }
      list.appendChild(row);
    }
    for (var k = 0; k < card.known.length; k++) {
      var suffix = card.known[k];
      if (!release.names) {
        addRow(suffix, true);
      } else {
        addRow(suffix, hasAsset(release, prefix + suffix));
      }
    }
    for (var e = 0; e < extras.length; e++) {
      addRow(extras[e], true);
    }
  }

  function updateInstallCards(release) {
    for (var c = 0; c < CARDS.length; c++) updateCard(CARDS[c], release);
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

  function chooseLabel(os) {
    if (os === "windows") return "选择 Windows 安装包";
    if (os === "macos") return "选择 macOS 安装包";
    if (os === "linux") return "选择 Linux 安装包";
    return "选择安装包";
  }

  // Direct download only when the OS, the architecture and the package are
  // unambiguous and the exact installer exists; otherwise the button sends
  // the visitor to the install section to choose.
  function applyHero(release, os, arm64) {
    var prefix = release ? prefixFor(release.tag) : "";
    function direct(suffix, text) {
      apply(assetUrl(release.tag, prefix + suffix), text);
    }
    function chooser() {
      apply("#install", chooseLabel(os));
    }
    if (!os) return; // Unknown or mobile: keep the default chooser behaviour.
    if (!release) {
      // The release could not be resolved; send the visitor to the release
      // page rather than leave a dead button.
      apply(LATEST_PAGE, "下载最新版本");
      return;
    }
    if (os === "windows") {
      if (arm64 === null) return chooser(); // Architecture unknown.
      if (arm64 === true) return chooser(); // No Windows ARM64 build.
      if (!hasAsset(release, prefix + "win-x64.exe")) return chooser();
      direct("win-x64.exe", "下载 Windows 安装包（x64）");
    } else if (os === "macos") {
      if (arm64 === null) arm64 = isAppleSilicon();
      if (arm64 === null) return chooser(); // Chip unknown: pick in the list.
      var suffix = arm64 ? "mac-arm64.dmg" : "mac-x64.dmg";
      if (!hasAsset(release, prefix + suffix)) return chooser();
      direct(suffix, arm64 ? "下载 macOS 版（Apple 芯片）" : "下载 macOS 版（Intel）");
    } else if (os === "linux") {
      // .deb and AppImage serve different distros and the distro cannot be
      // detected from a browser, so Linux always chooses from the list.
      chooser();
    }
  }

  var os = detectOS();
  function arm64For(os, done) {
    if (os === "windows" || os === "macos") return detectArm64(done);
    done(null);
  }
  arm64For(os, function (arm64) {
    fetchLatestRelease(function (release) {
      if (release) updateInstallCards(release);
      applyHero(release, os, arm64);
    });
  });
})();
