# Hyperframes Composition Brief: Atcora — Employee Walkthrough

## Objective
Create a short, friendly how-to walkthrough video that shows an Atcora employee (ATCO) how to use six parts of the webapp.

## Output
- Composition directory: `brag-output/composition/`
- Rendered video: `brag-output/brag.mp4`
- Format: landscape — 1920x1080
- Duration: 46.5s (a deliberate exception to the 15–25s brag default, because the user asked for a six-part how-to; see brag-plan.md)

## Source Material
- Project root: `atcora-origin/`
- Primary files read: `src/App.tsx` (routes), `src/components/DashboardLayout.tsx`, `src/components/shell/BottomNav.tsx` + `bottom-nav.module.css` + `nav-icons.tsx`, `src/pages/employee/EmployeeDashboard.tsx`, `src/components/roster/ShiftRosterView.tsx`, `src/lib/shiftRoster.ts`, `src/pages/employee/EmployeeLeavePage.tsx`, `src/components/leave/LeaveBalanceTiles.tsx` / `CompOffLedgerCard.tsx` / `leaveTones.ts`, `src/pages/employee/EmployeeLicenses.tsx`, `src/hooks/useLicenseDashboard.ts`, `src/pages/AppSettingsPage.tsx`, `src/components/SettingsPasswordForm.tsx`, `src/index.css`, `public/logo.png`
- Product name: Atcora
- Tagline / strongest claim: "Built for Kolkata ATCOs" (App Settings → About)
- Key UI to recreate: the mobile employee dashboard with its floating notched bottom nav, the Shift Roster date strip + shift selector, the Leave Summary balance tiles + Comp-Off Balance, the License Status gradient hero, and the Settings password card
- Copy that must appear verbatim (the app's own labels):
  - "Duty Overview", "TODAY", "TOMORROW", "Quick Actions", "Leave Overview", "License Status", "Comp Off", "Holidays", "Upcoming Schedule"
  - Bottom nav: "Dashboard", "Schedule", "Shift Roster", "BA Test"
  - "App Settings", "Password and Access Recovery", "Password Change Confirmation", "Send Confirmation Email", "Email Sent", "Confirmation email sent. Check your email to continue."
  - "Search name, position, unit...", "Today", "Morning" / "Afternoon" / "Night", "0700 – 1300" / "1300 – 1900" / "1900 – 0700", "On duty"
  - "Leave Summary", "Apply Leave", "Leave Availability", "Casual Leave", "Compensatory Off", "Restricted Holiday", "Earned Leave", "Comp-Off Balance", "Earned / Available / Used / Expired"
  - "Find all the details of license, ratings, expiry dates, and related validity records.", "Overall Readiness", "Renewal window", "Operational Ratings", "Compliance", "Current", "Due Soon"

## Creative Direction
- Tone preset: app-store
- Creative direction: calm, friendly product walkthrough for fellow ATCOs, like an onboarding tour from someone on your own watch
- Interpretation: clean slides and wipes, one idea per beat, generous holds; the instruction panel is the readable layer and the phone is the proof
- Angle: a persistent phone on the right plays the real mobile UI, a finger-tap ripple shows every tap, and a numbered instruction panel on the left says what to do. A six-chapter rail tracks progress.
- Hook: logo → phone rises with the live dashboard → "Your duty day, in your pocket."
- Outro / punchline: chapters tick to done → "That's your whole duty day. Sorted." → logo, atcora.in, Built for Kolkata ATCOs
- Avoid:
  - Generic SaaS language
  - Abstract filler visuals
  - Unrelated visual redesign of the app UI
  - Real employee data (all names, IDs and numbers are fictional)

## Visual Identity
- Background: `#0b1934` navy with localized radial glows (sky `rgba(56,189,248,*)`, green `rgba(78,225,160,*)`) — no full-screen linear gradient
- Text: `#FFFFFF` / `rgba(255,255,255,0.72)` on canvas; app UI uses the light theme (`#F9FAFB` page, `#FFFFFF` cards, gray-900 text)
- Accent: brand primary `#174AB0` (hsl 220 77% 39%), sky `#38BDF8`, green `#4EE1A0`, nav active `#1B6644`
- Display font: Inter 700/900 (the app's own font; bundled)
- Body font: Inter 400/700; mono accents JetBrains Mono
- Visual references from the project: the logo's radar arcs → a slow radar sweep behind the phone; the bottom-nav notch/bubble; the TODAY/TOMORROW purple/blue cards; the license gradient hero

## Storyboard
Use the storyboard in `brag-output/brag-plan.md` as the creative contract.

Scene summary:
1. Intro — 0.0–3.0s — logo, phone rises, "Your duty day, in your pocket."
2. Home screen — 3.0–9.5s — Duty Overview → Quick Actions → scroll to Upcoming Schedule
3. Bottom navigation — 9.5–15.0s — taps Schedule, Shift Roster, BA Test; bubble slides
4. Change password — 15.0–21.5s — gear → Settings → Send Confirmation Email → Email Sent
5. Shift Roster — 21.5–29.0s — tab → tap Thu 1 Oct → tap Night → Team B on duty
6. Leave & Comp-Off — 29.0–36.5s — Leave Overview → balance tiles → expiry rail → Comp-Off Balance
7. License status — 36.5–43.0s — License Status → hero + readiness → ratings & compliance
8. Outro — 43.0–46.5s — checklist, line, logo

## Audio
- Audio role: warm bed + consistent light UI layer
- Audio arc: fade in with the logo, steady under the walkthrough, fade under the final logo, one bell on the logo
- Music: `assets/music/happy-beats-business-moves-vol-1-by-ende-dot-app.mp3`
- Music treatment: ~0.30 volume, 0.6s fade-in, 1.5s fade-out at the end
- Music cue guidance: preset `assets/music/cues/happy-beats-business-moves-vol-1-by-ende-dot-app.music-cues.json` (in the skill), 120.19 BPM, beat period ≈ 0.4992s from 3.0186s; strong cues at 16.02, 17.02, 18.02, 20.02s within the analysed 0–25s window. Chapter arrivals are placed on the extrapolated beat grid; the password "Email Sent" payoff is locked to the 20.02s strong cue.
- Audio-reactive treatment: subtle — pre-extracted RMS/bass (`assets/audio-energy.js`) breathes the sky radial glow and radar sweep behind the phone; no visualizer graphics
- Audio-coupled moments:
  - every simulated tap — soft click
  - chapter panel arrival — light drop
  - Email Sent / balance tiles / readiness badge — small positive accent
  - outro logo — one bell
- SFX selection guidance: low-HF-risk picks (`interface/click_002/003/005`, `interface/drop_001/002`, `impact/impactSoft_medium_*`, `impact/impactBell_heavy_000`), 0.55–0.75 volume
- SFX analysis guidance: `skills/brag/assets/sfx/sfx-analysis.md`
- Exact SFX choice: chosen to match the implemented animation
- Audio files: copied into `brag-output/composition/assets/`

## Hyperframes Instructions
Single standalone `index.html`, one paused GSAP timeline on `window.__timelines["main"]`. The whole stage is one full-duration clip whose inner layers are animated by the timeline. Run `npx hyperframes check` before render.
