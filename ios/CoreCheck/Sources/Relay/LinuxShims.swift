// Only part of the check package. Apple platforms provide `String(localized:)`; elsewhere this
// stand-in returns the source text so the shared core compiles and its tests can run.
#if !canImport(Darwin)
struct LocalizedSourceText: ExpressibleByStringInterpolation {
    let text: String
    init(stringLiteral value: String) { text = value }
    init(stringInterpolation: DefaultStringInterpolation) { text = String(stringInterpolation: stringInterpolation) }
}

extension String {
    init(localized value: LocalizedSourceText) { self = value.text }
}
#endif
