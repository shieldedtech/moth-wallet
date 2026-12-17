import SwiftUI

/// A page the user saved or visited in the DApp browser.
struct SavedSite: Codable, Identifiable, Equatable {
    var id: String { url }
    var title: String
    let url: String

    /// The host, for a subtitle and as a fallback title.
    var host: String { URL(string: url)?.host ?? url }
}

/// The DApp browser's bookmarks, recent sites and home page, kept in UserDefaults on this
/// phone only. They are page addresses, not wallet data, so they need no Keychain.
@MainActor
final class BrowserLibrary: ObservableObject {
    @Published private(set) var bookmarks: [SavedSite]
    @Published private(set) var recents: [SavedSite]
    /// Opened when the browser starts and by the home button; empty means the start page.
    @Published private(set) var homePage: String

    private static let bookmarksKey = "browser.bookmarks"
    private static let recentsKey = "browser.recents"
    private static let homeKey = "browser.homePage"
    private static let recentLimit = 12

    init() {
        bookmarks = Self.load(Self.bookmarksKey)
        recents = Self.load(Self.recentsKey)
        homePage = UserDefaults.standard.string(forKey: Self.homeKey) ?? ""
    }

    func isBookmarked(_ url: String) -> Bool { bookmarks.contains { $0.url == url } }

    func toggleBookmark(title: String, url: String) {
        if isBookmarked(url) {
            bookmarks.removeAll { $0.url == url }
        } else {
            bookmarks.append(SavedSite(title: title.isEmpty ? (URL(string: url)?.host ?? url) : title, url: url))
        }
        save(bookmarks, Self.bookmarksKey)
    }

    func rename(_ site: SavedSite, to title: String) {
        guard let i = bookmarks.firstIndex(of: site) else { return }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        bookmarks[i].title = trimmed.isEmpty ? site.host : trimmed
        save(bookmarks, Self.bookmarksKey)
    }

    func deleteBookmarks(at offsets: IndexSet) {
        bookmarks.remove(atOffsets: offsets)
        save(bookmarks, Self.bookmarksKey)
    }

    func moveBookmarks(from source: IndexSet, to destination: Int) {
        bookmarks.move(fromOffsets: source, toOffset: destination)
        save(bookmarks, Self.bookmarksKey)
    }

    /// Records a finished page load, newest first, one entry per address.
    func recordVisit(title: String, url: String) {
        guard url.hasPrefix("https://") || url.hasPrefix("http://") else { return }
        recents.removeAll { $0.url == url }
        recents.insert(SavedSite(title: title.isEmpty ? (URL(string: url)?.host ?? url) : title, url: url), at: 0)
        recents = Array(recents.prefix(Self.recentLimit))
        save(recents, Self.recentsKey)
    }

    func deleteRecents(at offsets: IndexSet) {
        recents.remove(atOffsets: offsets)
        save(recents, Self.recentsKey)
    }

    func clearRecents() {
        recents = []
        save(recents, Self.recentsKey)
    }

    /// Empty sets the start page as home.
    func setHomePage(_ url: String) {
        homePage = url
        UserDefaults.standard.set(url, forKey: Self.homeKey)
    }

    private static func load(_ key: String) -> [SavedSite] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([SavedSite].self, from: data)) ?? []
    }

    private func save(_ sites: [SavedSite], _ key: String) {
        UserDefaults.standard.set(try? JSONEncoder().encode(sites), forKey: key)
    }
}

/// Shown when no page is open, or when home is the start page: bookmarks, then recent sites.
struct BrowserStartPage: View {
    @ObservedObject var library: BrowserLibrary
    let open: (String) -> Void
    @State private var renaming: SavedSite?
    @State private var newTitle = ""

    var body: some View {
        List {
            Section {
                if library.bookmarks.isEmpty {
                    Text("Tap the star while a DApp is open to bookmark it.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(library.bookmarks) { site in
                    row(site)
                        .contextMenu {
                            Button { newTitle = site.title; renaming = site } label: { Label("Rename", systemImage: "pencil") }
                            Button { library.setHomePage(site.url) } label: { Label("Set as home page", systemImage: "house") }
                        }
                }
                .onDelete(perform: library.deleteBookmarks)
                .onMove(perform: library.moveBookmarks)
            } header: {
                Text("Bookmarks")
            }

            if !library.recents.isEmpty {
                Section {
                    ForEach(library.recents) { row($0) }
                        .onDelete(perform: library.deleteRecents)
                    Button("Clear recent sites", role: .destructive) { library.clearRecents() }
                } header: {
                    Text("Recent")
                }
            }
        }
        .alert("Rename bookmark", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newTitle)
            Button("Save") { if let site = renaming { library.rename(site, to: newTitle) } }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func row(_ site: SavedSite) -> some View {
        Button { open(site.url) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(site.title).foregroundStyle(.primary).lineLimit(1)
                Text(site.host).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}
