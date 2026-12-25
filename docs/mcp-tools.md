# MCP tools

An SI connects to `POST /mcp` on the CareLive server. Every tool acts as the caregiver who signed in, and follows the same rules as the apps.

| Tool | What it does | Changes the record |
|---|---|---|
| `list_patients` | Lists the people you help care for | No |
| `get_care_overview` | Shows the team, medicines, supply and today's doses | No |
| `get_medication_calendar` | Shows every dose in a date range, and who gave it | No |
| `sync_medication_calendar` | Gives a calendar link with reminders | No |
| `get_medication_administration` | Checks whether one dose was given | No |
| `record_medication_administration` | Records a dose as given | Yes |
| `get_on_duty` | Shows who is on duty | No |
| `set_on_duty` | Starts, plans or ends your shift | Yes |
| `log_symptom` | Logs a symptom and returns general guidance | Yes |
| `get_symptoms` | Shows recent symptoms | No |
| `get_appointments` | Shows appointments and who is going | No |
| `save_appointment` | Adds or changes an appointment | Yes |
| `record_refill` | Adds picked-up doses to the supply | Yes |
| `get_recent_activity` | Shows what the team did recently | No |

An SI with **Only see** access can't use the tools that change the record.

The Claude Code plugin adds three more: `carelive_sign_in`, `carelive_auth_status` and `carelive_sign_out`.

## Answers an SI should expect

| Code | Meaning |
|---|---|
| `ALREADY_GIVEN` | This dose was already recorded. Say who gave it, and don't try again |
| `TOO_SOON` | Another dose was given a short time ago. Only continue if the person confirms it really happened |
| `NOT_DUE` | No dose is due near that time |
| `READ_ONLY` | This SI may only look |
| `NOT_SIGNED_IN` | The person needs to connect the SI first |
