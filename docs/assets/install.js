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
      var fresh = entry && Date.now() - entry.at < TAG_CACHE_MS;
      if (fresh && /^v\d+\.\d+\.\d+$/.test(entry.tag)) return entry.tag;
    } catch (error) {
      // Storage can be unavailable (private mode); fall through to the API.
    }
    return null;
  }

  function cacheTag(tag) {
    try {
      window.localStorage.setItem(
        TAG_CACHE_KEY,
        JSON.stringify({ tag: tag, at: Date.now() }),
      );
    } catch (error) {
      // Caching is best-effort; the resolved tag still applies.
    }
  }

  // Validates the API payload and collects the asset names. Returns null
  // unless the release tag is well-formed and at least one asset carries
  // the release's own filename prefix.
  function acceptRelease(data) {
    var tag = data?.tag_name;
    if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) return null;
    var prefix = prefixFor(tag);
    var assets = Array.isArray(data.assets) ? data.assets : [];
    var names = {};
    var matched = false;
    for (var asset of assets) {
      if (typeof asset?.name !== "string") continue;
      names[asset.name] = true;
      if (asset.name.startsWith(prefix)) matched = true;
    }
    if (!matched) return null;
    var allKnown = CARDS.every(function (card) {
      return card.known.every(function (suffix) {
        return names[prefix + suffix];
      });
    });
    if (allKnown) cacheTag(tag);
    return { tag: tag, names: names };
  }

  // Resolves the newest published release through GitHub's public API. Any
  // failure keeps the static fallback content (links to the release page).
  async function fetchLatestRelease() {
    var cached = readCachedTag();
    if (cached) return { tag: cached, names: null };
    if (!window.fetch) return null;
    try {
      var response = await fetch(LATEST_RELEASE_API, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) return null;
      return acceptRelease(await response.json());
    } catch (error) {
      // Network or JSON failure: the static release-page links stay in place.
      return null;
    }
  }

  function hasAsset(release, file) {
    // A cached tag was only stored once every known installer existed, so a
    // null asset map means everything is present.
    return !release.names || release.names[file] === true;
  }

  function archOf(suffix) {
    if (/arm64|aarch64/i.test(suffix)) return "ARM64";
    if (/x64|x86_64|amd64/i.test(suffix)) return "x64";
    return null;
  }

  function labelWindows(suffix) {
    var arch = archOf(suffix);
    var kind = suffix.startsWith("portable-") ? "便携版" : "安装版";
    return arch ? kind + "（" + arch + "）" : kind;
  }

  function labelMac(suffix) {
    var ext = suffix.endsWith(".zip") ? ".zip" : ".dmg";
    if (/arm64/i.test(suffix)) return "Apple 芯片（" + ext + "）";
    if (/x64/i.test(suffix)) return "Intel（" + ext + "）";
    return ext;
  }

  function labelLinux(suffix) {
    var arch = archOf(suffix);
    var tail = arch ? "，" + arch : "";
    if (suffix.endsWith(".deb")) return ".deb（Debian / Ubuntu" + tail + "）";
    if (suffix.endsWith(".rpm")) return ".rpm（Fedora / openSUSE" + tail + "）";
    return arch ? "AppImage（" + arch + "）" : "AppImage";
  }

  // Turns an installer filename suffix (after "AShareOS-<version>-") into a
  // Chinese label: platform-independent tokens only, the card gives the OS.
  function labelFor(suffix) {
    if (suffix.startsWith("mac-")) return labelMac(suffix);
    if (suffix.startsWith("linux-")) return labelLinux(suffix);
    if (suffix.endsWith(".exe")) return labelWindows(suffix);
    return suffix;
  }

  function addRow(list, release, prefix, suffix, present) {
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

  function extrasFor(card, release, prefix) {
    var extras = [];
    if (!release.names) return extras;
    for (var name in release.names) {
      if (card.match.test(name) && name.startsWith(prefix)) {
        extras.push(name.slice(prefix.length));
      }
    }
    return extras.sort(function (a, b) {
      return a.localeCompare(b);
    });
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
    for (var suffix of card.known) {
      seen[suffix] = true;
      addRow(list, release, prefix, suffix, hasAsset(release, prefix + suffix));
    }
    for (var extra of extrasFor(card, release, prefix)) {
      if (seen[extra]) continue;
      addRow(list, release, prefix, extra, true);
    }
  }

  function updateInstallCards(release) {
    for (var card of CARDS) updateCard(card, release);
    var version = document.getElementById("install-version");
    if (version) version.textContent = release.tag;
  }

  function detectOS() {
    var platform =
      navigator.userAgentData?.platform || navigator.platform || "";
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
    if (navigator.userAgentData?.getHighEntropyValues) {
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
      // Renderer probing is best-effort; unknown means the chooser.
      return null;
    }
  }

  function apply(href, text) {
    link.href = href;
    label.textContent = text;
  }

  // Sends the hero button to the install section, with the label naming the
  // detected OS so the visitor knows the choice is theirs to make.
  function chooser(os) {
    if (os === "windows") return apply("#install", "选择 Windows 安装包");
    if (os === "macos") return apply("#install", "选择 macOS 安装包");
    if (os === "linux") return apply("#install", "选择 Linux 安装包");
    apply("#install", "选择安装包");
  }

  function heroWindows(release, prefix, arm64) {
    // Only x64 builds exist; an unknown or ARM64 architecture chooses.
    if (arm64 !== false || !hasAsset(release, prefix + "win-x64.exe")) {
      return chooser("windows");
    }
    apply(
      assetUrl(release.tag, prefix + "win-x64.exe"),
      "下载 Windows 安装包（x64）",
    );
  }

  function heroMac(release, prefix, arm64) {
    var chip = arm64 === null ? isAppleSilicon() : arm64;
    if (chip === null) return chooser("macos"); // Chip unknown: pick in the list.
    var suffix = chip ? "mac-arm64.dmg" : "mac-x64.dmg";
    if (!hasAsset(release, prefix + suffix)) return chooser("macos");
    var text = chip ? "下载 macOS 版（Apple 芯片）" : "下载 macOS 版（Intel）";
    apply(assetUrl(release.tag, prefix + suffix), text);
  }

  // Direct download only when the OS, the architecture and the package are
  // unambiguous and the exact installer exists; otherwise the button sends
  // the visitor to the install section to choose.
  function applyHero(release, os, arm64) {
    if (!os) return; // Unknown or mobile: keep the default chooser behaviour.
    if (!release) {
      // The release could not be resolved; send the visitor to the release
      // page rather than leave a dead button.
      apply(LATEST_PAGE, "下载最新版本");
      return;
    }
    var prefix = prefixFor(release.tag);
    if (os === "windows") return heroWindows(release, prefix, arm64);
    if (os === "macos") return heroMac(release, prefix, arm64);
    // Linux: .deb and AppImage serve different distros and the distro cannot
    // be detected from a browser, so Linux always chooses from the list.
    chooser(os);
  }

  function start(os, arm64) {
    fetchLatestRelease().then(
      function (release) {
        if (release) updateInstallCards(release);
        applyHero(release, os, arm64);
      },
      function () {
        applyHero(null, os, arm64);
      },
    );
  }

  var os = detectOS();
  if (os === "windows" || os === "macos") {
    detectArm64(function (arm64) {
      start(os, arm64);
    });
  } else {
    start(os, null);
  }
})();
