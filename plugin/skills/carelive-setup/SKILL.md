---
name: carelive-setup
description: First-time setup for CareLive. Use when the CareLive plugin was just installed, when a CareLive tool says NOT_SIGNED_IN, or when the person asks to connect, sign in to, or set up CareLive, or to add their medication schedule to their calendar.
---

# Setting up CareLive

CareLive is the shared medication record for a person's care team. You act **as the person you're working for**, so they must sign in and give you permission first. Never guess or reuse anyone else's sign-in.

## 1. Check whether you're already connected

Call `carelive_auth_status`.

- `signed_in: true` → skip to step 3.
- `signed_in: false` → step 2.
- If a tool says it can't reach the server, tell the person CareLive isn't running at that address. For the local prototype: `cd carelive/server && npm start`.

## 2. Sign in (the person approves you in their app)

1. Tell the person what you're about to do and why, in one line: you need their OK to see their care team's medication record, and you'll ask before recording anything.
2. Call `carelive_sign_in`. It returns `open_this_link` and `code`.
3. Show the person the link and the code. Ask them to open it in the CareLive web app (or sign in there from the iOS app's account), **check the code matches**, choose a permission, and press **Allow**.
   - "See and record doses" lets you record doses and shifts.
   - "Only see" means you can answer questions but must not try to record anything.
4. When they say they're done (or straight away; it waits up to 60 s), call `carelive_sign_in` again.
5. Results:
   - `signed_in` → confirm who you're signed in as and what you may do.
   - `still_waiting` → ask if they've approved yet; call again. Use `restart: true` if the code expired.
   - `denied` → stop. Don't ask again unless they bring it up.

Never ask for or handle their CareLive password yourself.

## 3. Offer to put medications on their calendar

Once signed in, check whether they already have the CareLive medication calendar. Ask:

> "Want me to add the medication schedule to your calendar, with a reminder 10 minutes before each dose?"

Only if they say yes:

1. Call `sync_medication_calendar`.
2. Best option, a **subscription** (stays in sync when doses change):
   - Apple Calendar: give them `webcal_url` to open on their iPhone or Mac.
   - Google Calendar: calendar.google.com → Other calendars → **+** → **From URL** → paste `subscribe_url`.
   - If `how_to.note` says the server is on localhost, tell them Google can't reach it yet; Apple Calendar on the same Mac can.
3. If you have your own calendar tools (for example a Google Calendar connector) and they'd rather have events added directly: first look for existing events whose description or id starts with `carelive-` so you don't add duplicates, then create each event from `events` with its `reminder_minutes_before` as a reminder. Ask before creating them, and say how many you'll add.
4. Tell them what you did.

If they say no, don't bring it up again this session.
