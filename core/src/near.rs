//! The posts most like a search that nothing fits whole. One pass over the text, and only after a search found nothing.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::{Hit, snippet};
use crate::contract::{Found, Id};

const NEAR_LIMIT: usize = 5;

/// How much a place counts: title, result, text, comment.
const TITLE: u8 = 4;
const RESULT: u8 = 3;
const BODY: u8 = 2;
const COMMENT: u8 = 1;

/// What a query is made of: pairs of neighbouring characters where words are written without spaces, else the
/// beginning of a word, so that its other forms fit too.
struct Terms {
    all: Vec<Term>,
    /// For each word of the query, its terms.
    words: Vec<Vec<usize>>,
    /// The terms by how they begin (`head`), so that most of a text is passed over.
    heads: Vec<Vec<usize>>,
}

/// Characters that hold a sentence together: a pair with one of them says nothing of what it is about.
const FILLERS: &str = "的了吗呢么怎这那个是就也一不有在";

struct Term {
    text: String,
    /// Only at the beginning of a word.
    starts: bool,
}

fn spaced(c: char) -> bool {
    c.is_alphanumeric() && !unspaced(c)
}

/// Kana, Chinese characters and their extensions.
fn unspaced(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{3ffff}')
}

/// One number for the first character, whatever its case.
fn head(bytes: &[u8]) -> usize {
    match *bytes {
        [_, a, b, ..] if bytes[0] >= 0xe0 => usize::from(a.wrapping_mul(64) ^ b),
        _ => usize::from(bytes[0].to_ascii_lowercase()),
    }
}

impl Terms {
    fn new(words: &[String]) -> Self {
        let mut terms = Self { all: Vec::new(), words: Vec::new(), heads: vec![Vec::new(); 256] };
        for word in words {
            let chars: Vec<char> = word.chars().collect();
            let mut own = Vec::new();
            for run in chars.chunk_by(|&a, &b| (spaced(a) && spaced(b)) || (unspaced(a) && unspaced(b))) {
                if unspaced(run[0]) {
                    let telling = run.windows(2).filter(|pair| !pair.iter().any(|c| FILLERS.contains(*c)));
                    let pairs = telling.map(|pair| terms.add(pair.iter().collect(), false));
                    own.extend(pairs.collect::<Vec<_>>());
                } else if spaced(run[0]) && run.len() > 1 {
                    let kept = if run.len() > 4 { (run.len() * 2).div_ceil(3).max(4) } else { run.len() };
                    own.push(terms.add(run[..kept].iter().collect(), true));
                }
            }
            own.sort_unstable();
            own.dedup();
            if !own.is_empty() {
                terms.words.push(own);
            }
        }
        terms
    }

    fn add(&mut self, text: String, starts: bool) -> usize {
        if let Some(at) = self.all.iter().position(|t| t.text == text) {
            return at;
        }
        self.heads[head(text.as_bytes())].push(self.all.len());
        self.all.push(Term { text, starts });
        self.all.len() - 1
    }

    /// Which terms are in the text.
    fn mark(&self, text: &str, mut found: impl FnMut(usize)) {
        let bytes = text.as_bytes();
        for at in 0..bytes.len() {
            // (inside a character)
            if bytes[at] & 0xc0 == 0x80 {
                continue;
            }
            for &n in &self.heads[head(&bytes[at..])] {
                let term = &self.all[n];
                let fits =
                    bytes[at..].get(..term.text.len()).is_some_and(|b| b.eq_ignore_ascii_case(term.text.as_bytes()));
                if fits && !(term.starts && text[..at].chars().next_back().is_some_and(spaced)) {
                    found(n);
                }
            }
        }
    }

    /// Whether what a post has of the terms is enough to call it alike: a whole word, or a third of them all.
    fn enough(&self, places: &[u8]) -> bool {
        let has = |n: &usize| places[*n] > 0;
        self.words.iter().any(|word| word.iter().all(has)) || (0..places.len()).filter(has).count() * 3 >= places.len()
    }
}

struct Post {
    n: i64,
    /// The best place of each term.
    places: Vec<u8>,
    /// The comment with the most terms, the newest of equals, and how many those are.
    comment: Option<(Id, usize)>,
}

pub(super) fn near(
    conn: &Connection,
    project: Id,
    words: &[String],
    authors: &[i64],
    section: Option<&str>,
) -> rusqlite::Result<Vec<Hit>> {
    let terms = Terms::new(words);
    if terms.all.is_empty() {
        return Ok(Vec::new());
    }
    let theirs = |author: Option<i64>| authors.is_empty() || author.is_some_and(|a| authors.contains(&a));
    let mut posts = HashMap::<i64, Post>::new();

    let mut stmt = conn.prepare_cached(
        "select id, n, author, title, result, body from post where project=?1 and (?2 is null or section=?2)",
    )?;
    let mut rows = stmt.query(params![project, section])?;
    while let Some(row) = rows.next()? {
        let mut places = vec![0; terms.all.len()];
        // (of an author's post only the body is theirs)
        let of_post: &[_] = if authors.is_empty() { &[(3, TITLE), (4, RESULT), (5, BODY)] } else { &[(5, BODY)] };
        if theirs(row.get(2)?) {
            for &(column, place) in of_post {
                if let Some(text) = row.get_ref(column)?.as_str_or_null()? {
                    terms.mark(text, |n| places[n] = places[n].max(place));
                }
            }
        }
        posts.insert(row.get(0)?, Post { n: row.get(1)?, places, comment: None });
    }

    let mut stmt = conn.prepare_cached(
        "select c.post, c.id, c.author, c.body from comment c join post p on p.id=c.post
            where p.project=?1 and (?2 is null or p.section=?2)",
    )?;
    let mut rows = stmt.query(params![project, section])?;
    let mut here = vec![false; terms.all.len()];
    while let Some(row) = rows.next()? {
        if !theirs(row.get(2)?) {
            continue;
        }
        here.fill(false);
        terms.mark(row.get_ref(3)?.as_str()?, |n| here[n] = true);
        let count = here.iter().filter(|h| **h).count();
        if count == 0 {
            continue;
        }
        let (post, id): (i64, Id) = (row.get(0)?, row.get(1)?);
        let Some(post) = posts.get_mut(&post) else { continue };
        for (place, _) in post.places.iter_mut().zip(&here).filter(|(_, here)| **here) {
            *place = (*place).max(COMMENT);
        }
        if post.comment.is_none_or(|(best, most)| (count, id.0) > (most, best.0)) {
            post.comment = Some((id, count));
        }
    }

    // A term counts the more, the fewer posts have it.
    #[expect(clippy::cast_precision_loss, reason = "nobody has that many posts")]
    let rare: Vec<f64> = (0..terms.all.len())
        .map(|n| {
            let having = posts.values().filter(|p| p.places[n] > 0).count();
            (1.0 + posts.len() as f64 / having.max(1) as f64).ln()
        })
        .collect();
    let mut best: Vec<(f64, i64, Post)> = posts
        .into_iter()
        .filter(|(_, p)| terms.enough(&p.places))
        .map(|(id, p)| (p.places.iter().zip(&rare).map(|(&place, rare)| f64::from(place) * rare).sum(), id, p))
        .collect();
    best.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    best.truncate(NEAR_LIMIT);

    let shown: Vec<String> = terms.all.into_iter().map(|t| t.text).collect();
    best.into_iter()
        .map(|(_, id, post)| {
            // Where the most telling place is: the post itself, or else its best comment.
            let top = post.places.iter().copied().max().unwrap_or(0);
            let (sql, of, comment) = match (top, post.comment) {
                (COMMENT, Some((comment, _))) => {
                    ("select author, body from comment where id=?1", comment.0, Some(comment))
                }
                (TITLE, _) => ("select author, title from post where id=?1", id, None),
                (RESULT, _) => ("select author, result from post where id=?1", id, None),
                _ => ("select author, body from post where id=?1", id, None),
            };
            let (author, text): (Option<i64>, String) = conn.query_row(sql, [of], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let by =
                author.map(|a| conn.query_row("select name from member where id=?1", [a], |r| r.get(0))).transpose()?;
            Ok(Hit { n: post.n, found: Found { post: Id(id), comment, by, text: snippet(&text, &shown) } })
        })
        .collect()
}
