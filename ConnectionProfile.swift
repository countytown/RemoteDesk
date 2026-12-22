import Foundation

/// Local connection metadata only. Authentication belongs to the system SSH client.
struct ConnectionProfile: Encodable {
    enum ProfileError: Error { case invalid }
    let sshAlias: String
    let displayName: String
    let defaultDirectory: String

    static let file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("RemoteDesk", isDirectory: true).appendingPathComponent("config.json")

    var preferencesKey: String { "library." + sshAlias }

    init(_ fields: [String: Any]) throws {
        guard Set(fields.keys).isSubset(of: ["sshAlias", "displayName", "defaultDirectory"]),
              let alias = fields["sshAlias"] as? String,
              alias.range(of: #"\A[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\z"#, options:.regularExpression) != nil,
              let label = (fields["displayName"] ?? "") as? String,
              let dir = (fields["defaultDirectory"] ?? "") as? String,
              label.count <= 64, dir.utf8.count <= 4096,
              (label + dir).rangeOfCharacter(from: .controlCharacters) == nil,
              dir.isEmpty || dir == "~" || dir.hasPrefix("~/") || dir.hasPrefix("/") else {
            throw ProfileError.invalid
        }
        sshAlias = alias
        displayName = label.isEmpty ? "RemoteDesk" : label
        defaultDirectory = dir
    }

    static func load(from url: URL = file) throws -> ConnectionProfile? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let meta = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard meta.isRegularFile == true, meta.isSymbolicLink != true, (meta.fileSize ?? 0) <= 32768,
              let fields = try JSONSerialization.jsonObject(with: Data(contentsOf:url)) as? [String:Any]
        else { throw ProfileError.invalid }
        return try ConnectionProfile(fields)
    }

    func saveNew(to url: URL = file) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                               attributes: [.posixPermissions: 0o700])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        try encoder.encode(self).write(to:url,options:.withoutOverwriting)
        try fm.setAttributes([.posixPermissions:0o600], ofItemAtPath:url.path)
    }
}
