/**
 * The words of the Tailscale setup screen: per-OS steps and the
 * school-network fallbacks. Pure data, so the screen is a view of it
 * and tests can hold the copy to its promises — in particular that
 * there is no hosted relay to fall back to, because Roan has no
 * central service and inventing one in the copy would be a lie.
 *
 * The audience is a classmate with a laptop and a phone and no home
 * server: every step is something they can do on those two devices,
 * and "wait until tonight" is presented as a designed state, not a
 * failure.
 */

export type GuideOs = "windows" | "macos" | "linux" | "android";

export interface OsGuide {
  readonly os: GuideOs;
  readonly label: string;
  readonly downloadUrl: string;
  readonly downloadLabel: string;
  readonly steps: readonly string[];
}

export const OS_GUIDES: readonly OsGuide[] = [
  {
    os: "windows",
    label: "Windows",
    downloadUrl: "https://tailscale.com/download/windows",
    downloadLabel: "Download Tailscale for Windows",
    steps: [
      "Download and run the Tailscale installer, then open Tailscale from the system tray (bottom right, near the clock).",
      "Choose Log in and sign in with the same account you will use on your phone — Google, Microsoft, GitHub and others work. Use one account for both devices; two accounts means two separate tailnets that cannot see each other.",
      "When the tray icon shows Connected, come back here and tap Check again.",
      "Repeat on your phone with the same account. No server and no always-on computer is needed: the laptop and phone find each other directly.",
    ],
  },
  {
    os: "macos",
    label: "macOS",
    downloadUrl: "https://tailscale.com/download/mac",
    downloadLabel: "Download Tailscale for macOS",
    steps: [
      "Install Tailscale from the download page or the Mac App Store, then open it from the menu bar.",
      "Choose Log in and sign in with the same account you will use on your phone. One account for both devices — two accounts cannot see each other.",
      "Allow the VPN configuration when macOS asks; that permission is what lets your devices reach each other.",
      "When the menu bar icon shows Connected, come back here and tap Check again. Then repeat on your phone with the same account.",
    ],
  },
  {
    os: "linux",
    label: "Linux",
    downloadUrl: "https://tailscale.com/download/linux",
    downloadLabel: "Install Tailscale on Linux",
    steps: [
      "Follow the install page for your distribution (it adds Tailscale's package repository), then run: sudo tailscale up",
      "Open the sign-in link it prints and sign in with the same account you will use on your phone. One account for both devices — two accounts cannot see each other.",
      "Check it worked with: tailscale status — your laptop should list itself, and your phone once that is signed in too.",
      "Come back here and tap Check again, then repeat on your phone with the same account.",
    ],
  },
  {
    os: "android",
    label: "Android",
    downloadUrl: "https://tailscale.com/download",
    downloadLabel: "Get Tailscale for Android",
    steps: [
      "Install the Tailscale app from the Play Store (search for Tailscale) and open it.",
      "Sign in with the same account as your laptop. One account for both devices — two accounts cannot see each other.",
      "Allow the VPN connection when Android asks, and switch Tailscale on in its app. Android only allows one VPN at a time, so another VPN app would switch Tailscale off.",
      "Come back to Roan and tap Check again. Roan cannot ask the Tailscale app directly on Android, so it looks for this phone's tailnet address instead.",
    ],
  },
];

/** Which guide to open first, from the daemon's platform name. */
export function guideOsForPlatform(platform: string | undefined): GuideOs {
  switch (platform) {
    case "win32":
      return "windows";
    case "darwin":
      return "macos";
    case "android":
      return "android";
    default:
      return "linux";
  }
}

export interface FallbackOption {
  readonly title: string;
  readonly detail: string;
}

/**
 * When the tailnet cannot be reached — school Wi-Fi that blocks VPNs
 * or isolates clients. Every option is something the owner already
 * has; none of them is a service Roan runs, and the copy says so.
 */
export const SCHOOL_FALLBACKS: readonly FallbackOption[] = [
  {
    title: "Same Wi-Fi, without the school network in between",
    detail:
      "At home (or anywhere both devices share a network that lets them talk), Roan syncs directly over that Wi-Fi — Tailscale is only needed when the devices are apart. Pairing is the one moment they must definitely meet, so do the invite at home once; after that, sync simply waits for the next meeting.",
  },
  {
    title: "Phone hotspot",
    detail:
      "Turn on your phone's hotspot and join the laptop to it. The two devices are then on one small network that usually allows device-to-device traffic, and Tailscale can connect over the phone's mobile data. Mind your data allowance: sync itself is small, but the laptop will use the hotspot for everything else too.",
  },
  {
    title: "Through another device of yours, if you have one",
    detail:
      "If a third device of yours (a home computer, say) is awake and both the laptop and phone can reach it, the chain syncs through it — it is just another equal member of the chain, not a server. With only a laptop and phone this does not apply, and nothing is lost by skipping it.",
  },
  {
    title: "Wait and sync later",
    detail:
      "Each device keeps working on its own: chatting, tools and history all work offline, because every device holds the whole conversation. When the devices can reach each other again — tonight at home, say — the chain catches up by itself. Waiting is a designed state, not a failure.",
  },
];

/** The honest line the fallback section opens with. */
export const NO_RELAY_NOTE =
  "Roan has no relay and no server in the middle — that is the point of it — so there is no hosted fallback to switch on when a network blocks your devices from reaching each other. What there is: the options below, all using devices and networks you already have. Do not try to route around your school's network policy beyond what it allows; syncing later is fine.";
