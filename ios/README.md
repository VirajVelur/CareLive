# iPhone app

A SwiftUI app for iOS 17 and newer. It shows the same record as the web app and updates live.

1. Start the [server](../server).
2. Open `CareLive.xcodeproj` in Xcode.
3. Pick an iPhone simulator and press **Run**.

- `TodayView.swift`: today's doses
- `HealthView.swift` and `CareFeatures.swift`: symptoms, diagnoses, appointments and shifts
- `OtherViews.swift`: medications, team and settings
- `Reminders.swift`: reminders on the phone
- `API.swift` and `Models.swift`: talking to the server

To use a real iPhone, see [setup](../docs/setup.md#iphone-app).
