# Brag Plan: Atcora — Employee Walkthrough

## What is this app?
Atcora (ShiftBud / Shift ATCO) is the duty-roster and HR workspace built for Kolkata Air Traffic Controllers: your duty for today and tomorrow, the shift roster, leave and comp-off balances, and licence/rating/medical validity, all on your phone.

## The angle
A friendly "here's how you use it" walkthrough for an ATCO opening the app for the first time. It covers six things they asked about, in order: the home screen, the bottom navigation, changing your password, changing the date and shift in the Shift Roster, finding your leave and comp-off balance, and checking license status. The phone stays in one place on screen and the app's real mobile UI plays inside it. A finger-tap ripple shows every tap, and a numbered instruction panel beside the phone says what to do. It's a how-to, not an advert, so every chapter ends with the answer on screen.

## Hook (first 2-3 seconds)
The Atcora radar-tower logo lands on a deep navy sky, then the phone rises in with the employee dashboard already live. It says "Your duty day, in your pocket." and, smaller, "Employee guide · 6 things in under a minute". The chapter rail (1 Home · 2 Navigation · 3 Password · 4 Shift Roster · 5 Leave · 6 License) appears along the bottom so the viewer knows exactly what's coming.

## Key moments (the middle)
- Duty Overview card: purple TODAY and blue TOMORROW sub-cards show the shift and unit/position/team.
- The floating bottom nav's notched bubble slides Dashboard → Schedule → Shift Roster → BA Test, and each icon lifts as it becomes active.
- Settings gear → "Send Confirmation Email" flips to "Email Sent" with the green confirmation alert.
- Shift Roster: tap a day in the 7-day strip (it turns solid brand-blue), then tap **Night**. The panel header changes to "Night shift · 1900 – 0700 · On duty Team A".
- Leave Summary: four balance tiles. The Compensatory Off tile is highlighted ("3 available of 5"), then the amber expiry rail and the Comp-Off Balance stat strip (5 Earned · 3 Available · 2 Used · 0 Expired).
- License Status: the navy→blue→teal gradient hero with Overall Readiness, then the Operational Ratings and Compliance cards, each with a status badge ("Current", "21d left").

## Outro / punchline
The phone steps back and the six chapter chips light up one after another as a checklist. The final line is "That's your whole duty day. Sorted." The Atcora logo, "atcora.in" and "Built for Kolkata ATCOs" follow.

## User flow worth showing
Open the app → see your duty (Home) → move around with the bottom nav → do a task: set a password / pick a date and shift / read your balance / check validity. Every chapter shows entry (where to tap) → action (the tap) → result (the answer on screen).

## Tone
- Preset: app-store
- Creative direction: calm, friendly product walkthrough for fellow ATCOs, like an onboarding tour from someone on your own watch
- Interpretation: clean slides and wipes, one idea per beat, generous holds so every instruction can be read. No hype words, and the app's own labels are used verbatim so viewers recognise them on their phones.

## Format: landscape — 1920x1080
## Duration: 47s
(Final build: intro stretched to 3.5s so the hook line holds for ~1.8s. Every later chapter starts one beat later: 3.52 / 10.01 / 15.50 / 21.99 / 29.48 / 36.96 / 43.45s, all on the track's beat grid.)
Longer than the usual 15–25s brag on purpose: the user asked for a six-part how-to, and each chapter needs ~6–7s to show where to tap plus a readable hold on the answer. Nothing is padded; every chapter carries three short instruction lines.

## Visual identity (from the project)
- Background (video canvas): deep navy `#0b1934` → `#122849` → `#0f172a` (the App Settings hero gradient), with a soft sky-blue radial glow `rgba(56,189,248,0.2)` echoing the logo's radar arcs
- Brand primary: `hsl(220 77% 39%)` ≈ `#174AB0` (buttons, selected date)
- Accent sky: `#38BDF8`; accent green: `#4EE1A0` (logo arc / bottom-nav active in dark) and `#1B6644` (bottom-nav active in light)
- Phone UI: the app's light theme. Page `#F9FAFB` (gray-50), cards `#FFFFFF`, text `#111827`/`hsl(215 25% 27%)`, borders `hsl(214 32% 91%)`
- Text on canvas: `#FFFFFF`, secondary `rgba(255,255,255,0.72)`
- Display font: Inter 600/700 (the app's font); mono accents: JetBrains Mono
- Body font: Inter 400/500
- Strongest visual elements: the floating bottom nav with its sliding notch and bubble; the purple/blue TODAY/TOMORROW duty cards; the License Status gradient hero; the logo (`public/logo.png`)

## Share copy (draft)
New to Atcora? This 45-second tour shows where your duty, shift roster, leave and comp-off balance, license status and password settings live, all from your phone.

## Audio direction
- Role: warm bed plus a consistent light UI layer
- Music: `happy-beats-business-moves-vol-1-by-ende-dot-app.mp3` (2:44, upbeat, clean), which is long enough for ~46s with no loop
- Music treatment: fade in over ~0.6s, sit at ~0.30 (a little under the usual bed because viewers are reading), fade out over the last ~1.5s under the logo
- Music cue guidance: preset read (`assets/music/cues/happy-beats-business-moves-vol-1-by-ende-dot-app.music-cues.json`), ~120 BPM, beats every ~0.50s from 3.02s. Strong cues in the first 25s include 16.02, 17.02, 18.02, 20.02, 23.02s. Lock at most 1–3 chapter-title arrivals to strong cues (check the full-track JSON for cues past 25s for the later chapters and the outro logo). Instruction lines are text, so reveal them every ~4 beats (~2s), never every beat.
- Audio-reactive treatment: subtle. Music RMS/bass gently breathes the sky-blue radial glow behind the phone and the phone's soft shadow. No waveform or equalizer visuals.
- SFX posture: moderate, motion-matched, polished (0.55–0.75 volume)
- Audio-coupled moments: a soft click on every simulated tap; a light drop/slide as each chapter's panel changes; a small accent when the answer lands (Email Sent, balance tile highlight, readiness badge); one bell on the outro logo
- Restraint rule: no sound on every text line; no bright, high-frequency sounds repeated; nothing over the music at the moment an instruction line appears unless it's a tap

## Storyboard

### Scene 1 — Intro — 3.0s
Logo (`public/logo.png`) scales in on the navy sky with a faint radar-arc glow, then shifts left as the phone rises in on the right showing the employee dashboard. Left side: "Your duty day, in your pocket." (hold ≥1.5s) and the smaller "Employee guide · 6 things in under a minute". The 6-chapter rail fades in along the bottom.
Sequential/interaction: logo → phone → headline → rail
Audio intent: warm, welcoming start
Audio-coupled idea: soft reveal thud as the phone lands
Music: fade in
Transition mood: clean → Scene 2

### Scene 2 — 1 · Your home screen — 6.5s
Phone: the Dashboard (mobile layout). There's a slim header (hamburger, gear, bell, moon, avatar "AM") and the Duty Overview card (clock icon, "Duty Overview", "MORNING Shift" in blue). The purple TODAY card reads "Tue, 29 Sep / Morning Shift / Unit 2 · APP · Team B". The blue TOMORROW card reads "Wed, 30 Sep / Afternoon Shift / Unit 1 · ADC · Team B". Under them is the Quick Actions grid with 2×2 tiles: Leave Overview ("Apply for leave and leave summary"), License Status ("View license, rating, medical and ELPA data"), Comp Off (big "3", "Check balance and expiry status"), Holidays ("Durga Puja in 12 days"). The floating bottom nav sits at the bottom with Dashboard active.
Left panel: chapter number "1" + title "Your home screen", then three lines revealed ~2s apart and held:
  - "Today's and tomorrow's duty, at a glance"
  - "Quick Actions: Leave, License, Comp Off, Holidays"
  - "Scroll down for your upcoming schedule"
A highlight ring moves over each region in sync with its line (Duty Overview → Quick Actions). On the third line the phone content scrolls up to show "Upcoming Schedule" rows (Sep 30 Wed A, Oct 1 Thu M, Oct 2 Fri N with coloured duty badges).
Sequential/interaction: yes. Three instruction lines, highlight ring follows, then a simulated scroll.
Audio intent: settle in
Audio-coupled idea: light drop on the chapter title; none on the lines
Transition mood: smooth slide → Scene 3

### Scene 3 — 2 · Bottom navigation — 5.5s
Phone: the camera pushes in (phone scales up slightly, aligned to the bottom) onto the floating bottom nav: a white pill with a rounded notch cut-out and a raised bubble under the active icon. Tabs: Dashboard, Schedule, Shift Roster, BA Test. The tap ripple taps Schedule, then Shift Roster, then BA Test. Each time the notch and bubble slide over (springy overshoot), the icon lifts and turns green `#1B6644`, and its label fades out. The page behind swaps accordingly (schedule calendar, roster, BA test list), just a glimpse of each.
Left panel: "2" + "Bottom navigation", then:
  - "Dashboard · Schedule · Shift Roster · BA Test" (each word lights as its tab is tapped)
  - "One tap from any page"
Sequential/interaction: yes. Three simulated taps ~1.1s apart; the bubble slides each time.
Audio intent: tactile
Audio-coupled idea: soft click on each tap
Transition mood: slide → Scene 4

### Scene 4 — 3 · Change your password — 6.5s
Phone: back on the Dashboard header. The ripple taps the ⚙ gear icon (top right). The Settings page slides in: dark navy hero "App Settings" with badges "Settings Hub", "Atcora", "employee portal", then the section "ACCOUNT SECURITY / Password and Access Recovery" and the card "Password Change Confirmation" with the steps list ("1. Send the confirmation email to your authenticated address. 2. Open the secure link from the email. 3. Choose the new password on the reset page.") and the button "Send Confirmation Email". The ripple taps the button. It shows "Sending..." briefly, then "Email Sent", and a green alert appears: "Confirmation email sent. Check your email to continue."
Left panel: "3" + "Change your password", then:
  - "Tap ⚙ Settings, top right"
  - "Tap Send Confirmation Email"
  - "Open the link in your inbox and set a new password"
Sequential/interaction: yes. Two taps; the button changes state; the alert appears.
Audio intent: reassurance
Audio-coupled idea: click on each tap; small positive accent when the green alert lands
Transition mood: slide → Scene 5

### Scene 5 — 4 · Shift Roster: change date & shift — 7.5s
Phone: the ripple taps the "Shift Roster" tab in the bottom nav. The Shift Roster page shows a header card with the 7-day strip, ‹ and › week buttons at the ends, days "SAT 26 SEP … FRI 2 OCT", today (29) marked with a dot and selected in solid brand-blue. The second row has a search box "Search name, position, unit...", a calendar button "29 Sep 2026" and "Today". Below is the 3-way shift selector: Morning "Team B" (selected, primary border), Afternoon "Team A", Night "Team E". Under that is the shift panel "Morning shift · 0700 – 1300 · ON DUTY Team B · 14 on duty" with a few roster rows (fictional names; position badges like APP, ADC, SMC).
Taps, in order: (1) tap **Thu 1 Oct**. The selection moves there and the team badges re-derive (Morning Team D, Afternoon Team B, Night Team A). (2) tap **Night**. The panel header becomes "Night shift · 1900 – 0700 · ON DUTY Team A" and the rows swap.
Left panel: "4" + "Shift Roster", then:
  - "Tap a day — or ‹ › to change the week"
  - "📅 Calendar button jumps to any date"
  - "Pick Morning, Afternoon or Night — the team on duty updates"
The calendar button gets a brief highlight ring while line 2 is read (no popover needed).
Sequential/interaction: yes. Tab tap → date tap → shift tap, with results each time.
Audio intent: purposeful
Audio-coupled idea: click per tap; a light slide as the panel's rows change
Transition mood: slide → Scene 6

### Scene 6 — 5 · Leave & Comp-Off balance — 7.5s
Phone: back on the Dashboard. The ripple taps the **Leave Overview** Quick Action tile. The Leave Summary page slides in with the title "Leave Summary", "View your leave balances and usage from the official register", a year select "2026" and an "Apply Leave" button. Under "Leave Availability" is a 2×2 grid of tiles:
  - Casual Leave **8** "of 12 left" (sky bar)
  - Compensatory Off **3** "available of 5" (emerald bar with a grey used segment)
  - Restricted Holiday **1** "of 2 left" (amber bar)
  - Earned Leave **6** "days availed" (no bar)
Then the amber expiry rail: "1 comp-off expires within 30 days · earliest 14 Oct  View". Then the page scrolls to the "Comp-Off Balance" card with its Available/All toggle, the stat strip "5 Earned · 3 Available · 2 Used · 0 Expired", and two phone-layout rows, e.g. "16 Aug 2026 · Night OPE [OPE] · ● 15 days left (amber) · Expires 14 Oct 2026" and "07 Sep 2026 · Morning OPE [Comp-off] · ● 68 days left (green)".
Left panel: "5" + "Leave & Comp-Off balance", then:
  - "Quick Actions → Leave Overview"
  - "Top tiles show every leave balance"
  - "Comp-Off Balance lists each one with its expiry"
Highlight ring on the four tiles, then on the Comp Off tile, then on the ledger.
Sequential/interaction: yes. Tap, then the tiles arrive one by one (count up), then the rail and a scroll to the ledger.
Audio intent: clarity, a small payoff
Audio-coupled idea: click on the tap; soft card sounds as the four tiles land (accent first and last only)
Transition mood: slide → Scene 7

### Scene 7 — 6 · License status — 6.5s
Phone: back on the Dashboard. The ripple taps the **License Status** Quick Action tile. The License Status page opens with its rounded gradient hero (`#0f172a` → `#1d4ed8` → `#14b8a6`) showing the shield icon, "License Status", "Find all the details of license, ratings, expiry dates, and related validity records." and metric cards (License Number "ATCO/2014/0xx", Highest Rating "Approach (APP)", Active Ratings "3", Next Review "12 Jun 2027"). Then the Overall Readiness panel: "Renewal window" with an amber "WARNING" pill, "1 item is due soon.", and the tiles Expired 0 · Due Soon 1 · Last Sync. The page scrolls to Operational Ratings cards: Approach (APP) "Current" + "Active"; Aerodrome (ADC) "Current" + "Active"; and Compliance: Medical Fitness "Current", ELPA Level 5 "21d left" (amber).
Left panel: "6" + "License status", then:
  - "Quick Actions → License Status"
  - "Overall readiness: expired & due-soon at a glance"
  - "Every rating, medical & ELPA with its expiry"
Sequential/interaction: yes. Tap, hero reveal, then a scroll to the rating and compliance cards, which arrive one by one.
Audio intent: confidence
Audio-coupled idea: click on the tap; soft reveal as the hero lands
Transition mood: soft → Scene 8

### Scene 8 — Outro — 3.5s
The phone steps back and fades. The six chapter chips on the rail tick to checked one after another (fast, as a set). The centre line reads "That's your whole duty day. Sorted." (hold ≥1.2s), then the logo, "Atcora", "atcora.in" and "Built for Kolkata ATCOs".
Sequential/interaction: chips check in quick succession (accent only), then logo
Audio intent: warm landing
Audio-coupled idea: one bell on the logo landing
Transition mood: end

**Total: 3.5 + 6.5 + 5.5 + 6.5 + 7.5 + 7.5 + 6.5 + 3.5 = 47.0s**

**Music mood for this video:** upbeat, warm, unhurried
**Audio summary:** A friendly business-beats bed fades in with the logo and sits under the walkthrough, a quiet click lands on every tap and a few soft accents on each answer, and a single bell rings as the logo closes.

## Data note
Every name, ID, date and balance shown is fictional sample data made up for this demo. No real employee records are used.
