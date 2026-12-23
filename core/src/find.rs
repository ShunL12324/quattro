//! Project-scoped substring search, including text without word boundaries.

use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::contract::{Found, Id};
use crate::model;

pub(crate) struct Hit {
    pub n: i64,
    pub found: Found,
}

impl Store {
    pub(crate) fn session_project(&self, session: i64) -> rusqlite::Result<Id> {
        self.conn().query_row(
            "select p.project from session s join post p on s.post=p.id where s.id=?1",
            [session],
            |r| r.get(0),
        )
    }

    pub(crate) fn find(&self, project: Id, query: &str) -> rusqlite::Result<Vec<Hit>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn();
        if let Some(n) = query.strip_prefix('#').and_then(|s| s.parse::<u32>().ok()) {
            let hit = conn
                .query_row("select id, n, title from post where project=?1 and n=?2", params![project, n], |r| {
                    Ok(Hit { n: r.get(1)?, found: Found { post: r.get(0)?, comment: None, text: r.get(2)? } })
                })
                .optional()?;
            return Ok(hit.into_iter().collect());
        }

        let words: Vec<_> = query.split_whitespace().map(str::to_ascii_lowercase).collect();
        // A post is one hit even when words span title, result and body. Each comment is a separate hit.
        let mut stmt = conn.prepare_cached(
            "
            with words(w) as materialized (select value from json_each(?2)),
            posts as (
                select id,n,title,result,body,active_at,
                    case when exists (select 1 from words where instr(lower(p.title),w)) then 2
                         when exists (select 1 from words where instr(lower(p.result),w)) then 1
                         else 0 end rank
                from post p where project=?1 and not exists (
                    select 1 from words where instr(lower(p.title),w)=0 and
                      instr(lower(coalesce(p.result,'')),w)=0 and instr(lower(p.body),w)=0)
            ),
            hits(post,n,comment,text,rank,stamp) as (
                select id,n,null,case rank when 2 then title when 1 then result else body end,rank,active_at from posts
                union all
                select p.id,p.n,c.id,c.body,0,c.created_at from post p join comment c on c.post=p.id
                where p.project=?1 and not exists (select 1 from words where instr(lower(c.body),w)=0)
            )
            select post,n,comment,text from hits order by rank desc,stamp desc,post desc,comment desc limit 50
        ",
        )?;
        let hits = stmt
            .query_map(params![project, serde_json::json!(words).to_string()], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        drop(conn);
        Ok(hits
            .into_iter()
            .map(|(post, n, comment, text)| Hit { n, found: Found { post, comment, text: snippet(&text, &words) } })
            .collect())
    }
}

/// One readable line around the first matching word, even halfway down a long comment.
fn snippet(text: &str, words: &[String]) -> String {
    let lower = text.to_ascii_lowercase();
    let at = words.iter().filter_map(|w| lower.find(w)).min().unwrap_or(0);
    let line = text[..at].rfind('\n').map_or(0, |n| n + 1);
    let start = text[line..at].char_indices().rev().nth(39).map_or(line, |(n, _)| line + n);
    let excerpt: String = text[start..].chars().take_while(|&c| c != '\n').take(141).collect();
    let line = model::plain_line(&excerpt, 140);
    if start > 0 { format!("…{line}") } else { line }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_words_and_project_numbers_among_five_thousand_comments() {
        let store = Store::memory();
        store
            .conn()
            .execute_batch(
                "
            insert into project values (1,1,'One','/one','[]'),(2,1,'Two','/two','[]');
            insert into post(id,rev,key,project,n,title,result,body,created_at,active_at) values
                (1,1,'a',2,1,'水位图',null,'water',1,1),
                (2,1,'b',1,1,'水位图','Ready','',1,1),
                (3,1,'c',1,2,'A','水位图 ready','',6,6),
                (4,1,'d',1,3,'B',null,'ready 水位图',8,8);
            with recursive series(n) as (values(1) union all select n+1 from series where n<5000)
            insert into comment(id,rev,key,post,body,created_at)
                select n,1,'',4,case
                    when n > 4998 then 'Some background.' || char(10) || 'READY **水位图** 100%_'
                    else '条评论 other words' end,n from series;
        ",
            )
            .unwrap();
        let start = std::time::Instant::now();
        let hits = store.find(Id(1), "位图  rEaDy").unwrap();
        eprintln!("5000 comments, two words: {:?}", start.elapsed());
        let ids: Vec<_> = hits.iter().map(|h| (h.n, h.found.comment)).collect();
        assert_eq!(ids, [(1, None), (2, None), (3, Some(Id(5000))), (3, Some(Id(4999))), (3, None)]);
        assert_eq!(hits[2].found.text, "…READY 水位图 100%_");
        assert_eq!(store.find(Id(1), "#1").unwrap()[0].found.post, Id(2));
        assert!(store.find(Id(1), "#4").unwrap().is_empty());
        assert!(store.find(Id(2), "ready").unwrap().is_empty());
        assert_eq!(store.find(Id(1), "%_").unwrap().len(), 2);
        assert_eq!(store.find(Id(1), "条评论").unwrap().len(), 50);
        assert!(store.find(Id(1), " \t").unwrap().is_empty());
    }
}
