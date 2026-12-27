//! Omnid's search, asked from outside it (fork/research/omnid.mjs): it builds an index of made-up pages, says it is ready,
//! then answers a question a line, `{ text, networks, languages, offset }`, with what it found, in order. It times
//! nothing. The evaluator copies it into its own copies of the project, as an example built with the project's lockfile.
//! The pages are those of the project's `bench_search`.

use std::io::{BufRead, Write};

use omnid_core::{IndexedDoc, Network};
use omnid_index::{SearchIndex, SearchQuery, SearchResults};
use serde::Deserialize;

const DOCS: usize = 10_000;

const WORDS: [&str; 64] = [
    "onion",
    "service",
    "mirror",
    "index",
    "archive",
    "library",
    "forum",
    "market",
    "privacy",
    "relay",
    "circuit",
    "network",
    "search",
    "crawler",
    "garlic",
    "tunnel",
    "freesite",
    "torrent",
    "magnet",
    "peer",
    "swarm",
    "hash",
    "router",
    "gateway",
    "directory",
    "wiki",
    "blog",
    "news",
    "guide",
    "manual",
    "release",
    "download",
    "debian",
    "linux",
    "kernel",
    "package",
    "mail",
    "chat",
    "secure",
    "drop",
    "journalism",
    "leak",
    "document",
    "report",
    "science",
    "paper",
    "book",
    "music",
    "video",
    "film",
    "open",
    "source",
    "code",
    "project",
    "community",
    "help",
    "support",
    "contact",
    "about",
    "history",
    "update",
    "version",
    "stable",
    "rare",
];

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }

    /// Skewed towards the start of WORDS, like real text; "rare" is word 63.
    fn word(&mut self) -> &'static str {
        let r = self.next() % 1000;
        WORDS[((r * r) / 15_700) as usize % WORDS.len()]
    }

    fn text(&mut self, words: usize) -> String {
        (0..words).map(|_| self.word()).collect::<Vec<_>>().join(" ")
    }
}

fn build(docs: usize) -> (tempfile::TempDir, SearchIndex) {
    // In the folder it was started in: whoever kills it before it can tidy up owns that one.
    let dir = tempfile::tempdir_in(".").unwrap();
    let index = SearchIndex::open(dir.path()).unwrap();
    let mut rng = Rng(42);
    for i in 0..docs {
        let network = Network::ALL[i % 4];
        // One document in ten mirrors the previous one on another network.
        let hash = if i % 10 == 9 { format!("h{}", i - 1) } else { format!("h{i}") };
        index
            .upsert(&IndexedDoc {
                url: format!("http://site{}.example/{i}", i % 500),
                network,
                site: format!("site{}", i % 500),
                title: rng.text(6),
                description: rng.text(25),
                keywords: vec![],
                body: rng.text(300),
                content_hash: hash,
                info_hash: None,
                files: vec![],
                first_seen: 1_000,
                last_seen: 1_000,
                liveness: (rng.next() % 100) as f32 / 100.0,
                trust: 0.5,
                lang: Some(if i % 4 == 3 { "de" } else { "en" }.into()),
            })
            .unwrap();
    }
    index.commit().unwrap();
    (dir, index)
}

#[derive(Deserialize)]
struct Asked {
    text: String,
    networks: Vec<String>,
    languages: Vec<String>,
    offset: usize,
}

/// FNV-1a, which is the same everywhere.
fn digest(text: &str) -> u64 {
    text.bytes()
        .fold(0xcbf2_9ce4_8422_2325, |digest, byte| (digest ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3))
}

/// The counts a reader is shown, which are there when nothing was found too, then each result by its content, with a digest
/// of all that is shown of it: a search that is fast as it leaves some of that out has another answer. The score isn't
/// shown, and is only a way to the order.
fn told(mut found: SearchResults) -> Vec<String> {
    let counts = serde_json::json!([found.total, found.network_counts, found.relaxed, found.fuzzy]).to_string();
    let counts = format!("counts {:016x}", digest(&counts));
    let hits = found.hits.iter_mut().map(|hit| {
        hit.score = 0.0;
        format!("{} {:016x}", hit.content_hash, digest(&serde_json::to_string(hit).unwrap()))
    });
    std::iter::once(counts).chain(hits).collect()
}

fn main() {
    let (_dir, index) = build(DOCS);
    let mut lines = std::io::stdin().lock().lines();
    let mut out = std::io::stdout().lock();
    let mut say = |answer: serde_json::Value| {
        writeln!(out, "{answer}").unwrap();
        out.flush().unwrap();
    };
    // The first line only asks whether it is ready.
    lines.next();
    say("ready".into());
    for line in lines {
        let Asked { text, networks, languages, offset } = serde_json::from_str(&line.unwrap()).unwrap();
        let networks = networks.iter().map(|name| name.parse().expect("a network")).collect();
        let query = SearchQuery { text, networks, languages, offset, limit: 20 };
        say(told(index.search(&query).unwrap()).into());
    }
}
