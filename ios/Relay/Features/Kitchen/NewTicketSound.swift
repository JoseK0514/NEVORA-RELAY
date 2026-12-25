import AVFoundation
import os
import SwiftUI

/// The one soft sound for a new ticket. It keeps quiet when the device is silenced, and other sound,
/// such as the kitchen's music, plays on.
final class NewTicketSound: @unchecked Sendable {
    static let shared = NewTicketSound()
    /// The switch on this device. On until somebody turns it off.
    static let settingKey = "newTicketSound"

    /// Everything below is used on this queue only: the system can take a moment to open the speaker,
    /// and the board must not wait for it.
    private let queue = DispatchQueue(label: "com.nevora.relay.new-ticket-sound", qos: .userInitiated)
    private var player: AVAudioPlayer?
    private let log = Logger(subsystem: "com.nevora.relay", category: "sound")

    private init() {}

    func play() {
        queue.async { [self] in
            do {
                // Ambient follows the silent switch and mixes with what is already playing.
                try AVAudioSession.sharedInstance().setCategory(.ambient)
                if player == nil, let url = Bundle.main.url(forResource: "new-ticket", withExtension: "wav") {
                    player = try AVAudioPlayer(contentsOf: url)
                }
                player?.currentTime = 0
                player?.play()
            } catch {
                log.error("The sound for a new ticket did not play: \(error.localizedDescription)")
            }
        }
    }
}

/// Turns the sound for new tickets on or off on this device.
struct NewTicketSoundSwitch: View {
    @AppStorage(NewTicketSound.settingKey) private var isOn = true

    var body: some View {
        Button {
            isOn.toggle()
            // Turning it on lets the person hear what it sounds like, and whether the device is silenced.
            if isOn { NewTicketSound.shared.play() }
        } label: {
            Label("Sound for new tickets", systemImage: isOn ? "bell.fill" : "bell.slash.fill")
                .labelStyle(.iconOnly)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("Sound for new tickets"))
        .accessibilityValue(isOn ? Text("On") : Text("Off"))
        .accessibilityAddTraits(.isToggle)
        .accessibilityIdentifier("ticket-sound")
    }
}

/// Keeps the screen lit while a board is open, and only then: a board that went away, was locked or
/// is behind another tab lets the device sleep as usual.
@MainActor
enum ScreenAwake {
    private static var boards = 0 {
        didSet { UIApplication.shared.isIdleTimerDisabled = boards > 0 }
    }

    static func hold() { boards += 1 }
    static func release() { boards = max(0, boards - 1) }
}
