//! Pure tray state model and generated RGBA icons, kept independent of Tauri
//! so the states and priority rules are covered by unit tests.

use serde::Serialize;

use crate::hub_open::safe_hub_url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TrayState {
    NotPaired,
    Offline,
    Online,
    Working,
    Paused,
}

impl TrayState {
    pub fn key(self) -> &'static str {
        match self {
            Self::NotPaired => "not_paired",
            Self::Offline => "offline",
            Self::Online => "online",
            Self::Working => "working",
            Self::Paused => "paused",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayModel {
    pub state: TrayState,
    pub status_text: String,
    pub detail_text: Option<String>,
    pub tooltip: String,
    pub stop_enabled: bool,
    pub resume_enabled: bool,
    /// The "Open tinybots" item: on for a paired computer whose saved Hub
    /// address is a valid http(s) URL, so it can never launch anything else.
    pub open_enabled: bool,
}

pub fn build_tray_model(
    paired: bool,
    paused: bool,
    connected: bool,
    working_bots: &[String],
    hub_url: Option<&str>,
) -> TrayModel {
    let mut bots: Vec<String> = working_bots
        .iter()
        .map(|bot| bot.trim())
        .filter(|bot| !bot.is_empty())
        .map(str::to_string)
        .collect();
    bots.sort();
    bots.dedup();

    let (state, status_text) = if !paired {
        (TrayState::NotPaired, "Not paired")
    } else if paused {
        (TrayState::Paused, "Paused")
    } else if !connected {
        (TrayState::Offline, "Offline")
    } else if bots.is_empty() {
        (TrayState::Online, "Online")
    } else {
        (TrayState::Working, "Working")
    };

    let detail_text = if state == TrayState::Working {
        Some(format!("Working now: {}", bots.join(", ")))
    } else {
        None
    };
    let tooltip = match &detail_text {
        Some(detail) => format!("tinybots — {status_text} · {detail}"),
        None => format!("tinybots — {status_text}"),
    };

    TrayModel {
        state,
        status_text: status_text.to_string(),
        detail_text,
        tooltip,
        stop_enabled: paired && !paused,
        resume_enabled: paused,
        open_enabled: paired && hub_url.and_then(safe_hub_url).is_some(),
    }
}

/// 32x32 RGBA tray icon for one state. Distinct colors and shapes make the
/// five states recognisable without relying on a tooltip.
pub fn tray_icon_rgba(state: TrayState) -> (Vec<u8>, u32, u32) {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let center = (SIZE as f32 - 1.0) / 2.0;

    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let color = match state {
                TrayState::NotPaired => {
                    if (9.5..=12.5).contains(&dist) {
                        Some([0x6E, 0x77, 0x81, 0xFF])
                    } else {
                        None
                    }
                }
                TrayState::Offline => {
                    if dist <= 11.0 {
                        Some([0x8A, 0x93, 0x9C, 0xFF])
                    } else {
                        None
                    }
                }
                TrayState::Online => {
                    if dist <= 11.0 {
                        Some([0x17, 0xA6, 0x73, 0xFF])
                    } else if dist <= 3.2 {
                        Some([0xFF, 0xFF, 0xFF, 0xFF])
                    } else {
                        None
                    }
                }
                TrayState::Working => {
                    if dist <= 11.0 {
                        Some([0xF6, 0xA3, 0x5D, 0xFF])
                    } else if dist <= 4.0 {
                        Some([0xFF, 0xFF, 0xFF, 0xFF])
                    } else {
                        None
                    }
                }
                TrayState::Paused => {
                    if dist <= 11.0 {
                        let in_left = (10..=13).contains(&x) && (9..=22).contains(&y);
                        let in_right = (18..=21).contains(&x) && (9..=22).contains(&y);
                        if in_left || in_right {
                            Some([0xFF, 0xFF, 0xFF, 0xFF])
                        } else {
                            Some([0xE8, 0xBE, 0x47, 0xFF])
                        }
                    } else {
                        None
                    }
                }
            };
            if let Some([r, g, b, a]) = color {
                let idx = ((y * SIZE + x) * 4) as usize;
                rgba[idx] = r;
                rgba[idx + 1] = g;
                rgba[idx + 2] = b;
                rgba[idx + 3] = a;
            }
        }
    }
    (rgba, SIZE, SIZE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bots(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_string()).collect()
    }

    #[test]
    fn tray_states_follow_priority_and_menu_enabled_rules() {
        let not_paired = build_tray_model(false, true, false, &[], None);
        assert_eq!(not_paired.state, TrayState::NotPaired);
        assert_eq!(not_paired.status_text, "Not paired");
        assert!(!not_paired.stop_enabled);
        assert!(not_paired.resume_enabled);

        let paused = build_tray_model(true, true, true, &bots(&["pip"]), None);
        assert_eq!(paused.state, TrayState::Paused);
        assert!(!paused.stop_enabled);
        assert!(paused.resume_enabled);

        let offline = build_tray_model(true, false, false, &[], None);
        assert_eq!(offline.state, TrayState::Offline);
        assert!(offline.stop_enabled);
        assert!(!offline.resume_enabled);

        let online = build_tray_model(true, false, true, &[], None);
        assert_eq!(online.state, TrayState::Online);
        assert_eq!(online.status_text, "Online");

        let working = build_tray_model(true, false, true, &bots(&["sunny", "pip", "sunny"]), None);
        assert_eq!(working.state, TrayState::Working);
        assert_eq!(
            working.detail_text.as_deref(),
            Some("Working now: pip, sunny")
        );
        assert!(working.tooltip.contains("pip, sunny"));
    }

    #[test]
    fn open_tinybots_is_enabled_only_for_a_paired_valid_hub_address() {
        let hub = Some("https://hub.example.com");
        assert!(build_tray_model(true, false, true, &[], hub).open_enabled);
        assert!(build_tray_model(true, true, false, &[], hub).open_enabled);
        // Not paired: disabled even with a saved address still on disk.
        assert!(!build_tray_model(false, false, false, &[], hub).open_enabled);
        // Paired but the saved address is missing or not a plain http(s) URL.
        assert!(!build_tray_model(true, false, true, &[], None).open_enabled);
        for bad in [
            "",
            "not a url",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://user:hunter2@hub.example.com",
        ] {
            assert!(
                !build_tray_model(true, false, true, &[], Some(bad)).open_enabled,
                "enabled for {bad:?}"
            );
        }
    }

    #[test]
    fn every_tray_icon_state_has_distinct_visible_pixels() {
        let states = [
            TrayState::NotPaired,
            TrayState::Offline,
            TrayState::Online,
            TrayState::Working,
            TrayState::Paused,
        ];
        let mut icons = Vec::new();
        for state in states {
            let (rgba, width, height) = tray_icon_rgba(state);
            assert_eq!((width, height), (32, 32));
            assert_eq!(rgba.len(), 32 * 32 * 4);
            assert!(rgba.chunks(4).any(|pixel| pixel[3] > 0));
            icons.push(rgba);
        }
        for left in 0..icons.len() {
            for right in (left + 1)..icons.len() {
                assert_ne!(icons[left], icons[right]);
            }
        }
    }
}
