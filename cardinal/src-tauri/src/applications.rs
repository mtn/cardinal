//! App-first ordering for the desktop's ordinary, unscoped searches.
use search_cache::{SearchCache, SearchOptions, SearchQuery, SlabIndex};
use std::{collections::HashSet, path::PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Rank {
    Exact,
    Prefix,
    Contains,
    Alias,
}

fn rank(name: &str, query: &str) -> Option<Rank> {
    if name == query {
        Some(Rank::Exact)
    } else if name.starts_with(query) {
        Some(Rank::Prefix)
    } else if query.split_whitespace().all(|word| name.contains(word)) {
        Some(Rank::Contains)
    } else if (name == "system settings"
        && matches!(
            query,
            "system preferences" | "system prefs" | "preferences" | "prefs"
        ))
        || (query.len() > 1
            && name
                .split_whitespace()
                .filter_map(|word| word.chars().next())
                .eq(query.chars()))
    {
        Some(Rank::Alias)
    } else {
        None
    }
}

pub fn matches(cache: &SearchCache, query: &SearchQuery, options: SearchOptions) -> Vec<SlabIndex> {
    let text = query.query.as_deref().unwrap_or_default().trim();
    if cache.is_noop()
        || text.is_empty()
        || query.directory_query.is_some()
        || !options.case_insensitive
        || !text
            .chars()
            .all(|c| c.is_alphanumeric() || " .-_".contains(c))
    {
        return Vec::new();
    }
    let text = text.to_lowercase();
    let text = text.strip_suffix(".app").unwrap_or(&text);
    if text.is_empty() {
        return Vec::new();
    }

    // Read only the indexed installation directories. Never promote nested
    // helpers, SDKs, downloads or copies on macOS update volumes.
    let roots = [
        PathBuf::from("/System/Applications"),
        PathBuf::from("/Applications"),
    ]
    .into_iter()
    .chain(std::env::home_dir().map(|home| home.join("Applications")));
    let mut apps = Vec::new();
    for root in roots {
        for dir in [&root, &root.join("Utilities")] {
            for (id, node) in cache.children_of(dir) {
                let Some(stem) = node.name().strip_suffix(".app") else {
                    continue;
                };
                let name = stem.to_lowercase();
                if let Some(rank) = rank(&name, text) {
                    apps.push((rank, name, id));
                }
            }
        }
    }
    // Prefer the shorter completion (e.g. System Settings before System Information).
    apps.sort_by(|a, b| (a.0, a.1.len(), &a.1).cmp(&(b.0, b.1.len(), &b.1)));
    apps.into_iter().map(|(_, _, id)| id).collect()
}

pub fn promote(results: &mut Vec<SlabIndex>, apps: &[SlabIndex]) {
    if apps.is_empty() {
        return;
    }
    // Keep file order and avoid allocating a second full result set.
    let promoted: HashSet<_> = apps.iter().copied().collect();
    results.retain(|id| !promoted.contains(id));
    results.extend_from_slice(apps);
    results.rotate_right(apps.len());
}

#[cfg(test)]
mod tests {
    use super::*;
    use search_cancel::CancellationToken;
    use std::path::Path;

    #[test]
    fn matches_app_names_before_aliases() {
        assert_eq!(rank("safari", "safari"), Some(Rank::Exact));
        assert_eq!(rank("safari", "saf"), Some(Rank::Prefix));
        assert_eq!(rank("kagi for safari", "safari"), Some(Rank::Contains));
        assert_eq!(rank("system settings", "settings"), Some(Rank::Contains));
        assert_eq!(
            rank("system settings", "system preferences"),
            Some(Rank::Alias)
        );
        assert_eq!(rank("google chrome", "gc"), Some(Rank::Alias));
        assert_eq!(rank("system settings", "terminal"), None);
    }

    #[test]
    fn inserts_aliases_and_preserves_file_order_without_duplicate_apps() {
        let mut results = [4, 3, 1, 2].map(SlabIndex::new).to_vec();
        promote(&mut results, &[1, 3, 5].map(SlabIndex::new));
        assert_eq!(results, [1, 3, 5, 4, 2].map(SlabIndex::new));
    }

    #[test]
    #[ignore = "uses the local Mac's installed applications"]
    fn installed_applications() {
        let opts = SearchOptions {
            case_insensitive: true,
        };
        for (root, cases) in [
            (
                "/System/Applications",
                &[
                    ("system settings", "System Settings.app"),
                    ("sys", "System Settings.app"),
                    ("settings", "System Settings.app"),
                    ("System Preferences", "System Settings.app"),
                    ("term", "Utilities/Terminal.app"),
                ][..],
            ),
            (
                "/Applications",
                &[("safari", "Safari.app"), ("saf", "Safari.app")][..],
            ),
        ] {
            let root = Path::new(root);
            let mut cache = SearchCache::walk_fs(root);
            for &(text, expected) in cases {
                let mut query = SearchQuery {
                    query: Some(text.into()),
                    directory_query: None,
                };
                let apps = matches(&cache, &query, opts);
                let mut results = cache
                    .search_query_with_options(query.clone(), opts, CancellationToken::noop())
                    .unwrap()
                    .nodes
                    .unwrap();
                promote(&mut results, &apps);
                assert_eq!(
                    cache.node_path(results[0]).unwrap(),
                    root.join(expected),
                    "{text}"
                );
                assert_eq!(results.iter().filter(|&&id| id == apps[0]).count(), 1);
                assert!(matches(&cache, &query, SearchOptions::default()).is_empty());
                query.directory_query = Some("tmp".into());
                assert!(matches(&cache, &query, opts).is_empty());
            }
        }
    }
}
