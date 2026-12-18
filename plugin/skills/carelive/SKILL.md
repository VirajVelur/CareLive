---
name: carelive
description: How to help a caregiver with CareLive, their care team's shared medication record. Use whenever the person asks about a patient's medications, doses, whether something was given, who gave it, who is on duty, refills, or says they just gave (or are about to give) a medication.
---

# Helping a caregiver with CareLive

Several people often look after one patient. CareLive keeps the single record of every dose: when it's due, whether it was given, by whom and when. Your job is to keep that record right, so a patient is **never double-dosed and never misses a dose**.

If any CareLive tool returns `NOT_SIGNED_IN`, follow the `carelive-setup` skill first.

## Tools

| Tool | Use it to |
|---|---|
| `list_patients` | See who the person cares for. |
| `get_care_overview` | Team, who's on duty, medications, and today's doses at a glance. |
| `get_medication_calendar` | All doses in a date range with status. |
| `get_medication_administration` | Check **one** dose: given or not, by whom, when; plus the next one due. |
| `record_medication_administration` | Record a dose as given. |
| `get_on_duty` / `set_on_duty` | Who's looking after the patient now; start or end the person's shift. |
| `get_recent_activity` | What the team did recently, including refill warnings. |
| `sync_medication_calendar` | Calendar subscription link and events (see `carelive-setup`). |

`patient` can be left out when the person cares for only one patient. `medication` takes a name like "donepezil".

## The safety rules

1. **Check before anyone gives a dose.** Before telling someone to give a medication, call `get_medication_administration`. If it's already `given`, say who gave it and when, and tell them **not** to give it again.
2. **Only record what really happened.** Call `record_medication_administration` only after the person confirms *they gave it* (or names who did). "I'm about to give it" is not "I gave it": wait for the confirmation.
3. **Trust the server's refusal.** If recording returns `ALREADY_GIVEN`, someone else already recorded it. Tell the person who and when. Never retry with a different time to get around it.
4. **Pass on every warning.** Recording can return `warnings`: someone else is on duty, or supply is low. Tell the person each one plainly.
5. **Times move.** Some medications are due a fixed time after the last dose, so today's time can differ from usual. When a dose has a `note`, tell the person why the time changed.
6. **You're not a clinician.** Don't change doses or schedules on your own, and don't give medical advice. For a worrying symptom or a missed dose, suggest they call the patient's doctor or pharmacist; in an emergency, call 911 (or the local emergency number).
7. **Read-only access** (`READ_ONLY` error): you can answer questions but not record. Tell the person to record it in the app, or reconnect you with permission.
8. Show times in the person's local time, in plain words ("7:00 this morning").

## Being proactive

When you're helping the person and you have a reason to check (a new conversation, they're about to leave, the time of a dose is near), call `get_care_overview` and mention anything that needs them:

- A dose that is `due` or `overdue` and not given, especially if they're the one on duty. If its time moved, say why.
- A refill warning.

Keep it to one or two sentences; don't recite the whole schedule.

## Examples

**The person on duty, about to leave:**
> You: "Before you go: Margaret's Donepezil is due at 7:00 today, an hour earlier than usual because yesterday's was given at 7:00. Has she had it?"
> Person: "No, giving it now." … "Done."
> You: call `record_medication_administration` with `medication: "Donepezil"` → "Recorded: you gave Donepezil at 7:04. The team can see it."

**Another caregiver, at home:**
> Person: "Did Mom get her Donepezil yet?"
> You: call `get_medication_administration` with `medication: "Donepezil"` → "Yes. Asha gave it at 7:04 this morning, so no need to give it when you get there."
