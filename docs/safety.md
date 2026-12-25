# Safety and limits

CareLive gives general guidance, not medical advice. **In an emergency, call 911.** Don't use this prototype for real care or real medical data.

## What the server checks

These checks are in code, so they work the same way for every app and every SI:

- The same scheduled dose can't be recorded twice.
- A dose too soon after the last one is refused unless a person confirms it.
- An SI can only do what the person allowed.
- Only the care team can see a patient's record.

## What it can't promise

- **What an SI says.** CareLive tells an SI not to suggest medicines and to confirm which dose it is recording. Those are instructions, and an SI can still ignore them.
- **Spotting every emergency.** The check on typed descriptions caught 28 of 50 test descriptions. That is why emergency signs come first on the list, and the 911 button is always on the logging screen of the iPhone app.
- **What really happened.** CareLive only knows what people record.

## Before real families use it

- Have a nurse or doctor review the symptom guidance.
- Confirm that a new member owns their email address. Today, signing up with an invited address joins the team without checking.
- Remove the demo accounts, and host it on a secure server.
- Handle time zones. Schedules use the server's time zone today.
- Check which health privacy laws apply.
