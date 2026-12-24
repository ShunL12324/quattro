//! Project-scoped substring search, including text without word boundaries.

mod near;

use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::contract::{Found, Id};
use crate::model;

pub(crate) const FIND_LIMIT: usize = 50;

pub(crate) struct Hit {
    pub n: i64,
    pub found: Found,
}

pub(crate) struct Hits {
    pub items: Vec<Hit>,
    pub more: bool,
    /// Nothing has all the words: `items` are the posts most like them.
    pub near: bool,
}

impl Hits {
    fn exact(items: Vec<Hit>) -> Self {
        Self { items, more: false, near: false }
    }
}

impl Store {
    pub(crate) fn session_project(&self, session: i64) -> rusqlite::Result<Id> {
        self.conn().query_row(
            "select p.project from session s join post p on s.post=p.id where s.id=?1",
            [session],
            |r| r.get(0),
        )
    }

    pub(crate) fn find(&self, project: Id, query: &str, section: Option<&str>) -> rusqlite::Result<Hits> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Hits::exact(Vec::new()));
        }
        let section = section.map(str::trim).filter(|s| !s.is_empty());
        let conn = self.conn();
        if !conn.query_row("select exists(select 1 from listed_project where id = ?1)", [project], |r| {
            r.get::<_, bool>(0)
        })? {
            return Ok(Hits::exact(Vec::new()));
        }
        if let Some(n) = query.strip_prefix('#').and_then(|s| s.parse::<u32>().ok()) {
            let sql = "select id, n, title, (select name from member where id=author) from post
                where project=?1 and n=?2 and (?3 is null or section=?3)";
            let hit = conn
                .query_row(sql, params![project, n, section], |r| {
                    let found = Found { post: r.get(0)?, comment: None, by: r.get(3)?, text: r.get(2)? };
                    Ok(Hit { n: r.get(1)?, found })
                })
                .optional()?;
            return Ok(Hits::exact(hit.into_iter().collect()));
        }

        // `@name` of a member: only what they wrote. Helpers of several posts may share a name. Any other `@` is a word.
        let mut named = conn.prepare_cached("select id from member where project=?1 and lower(name)=?2")?;
        let (mut words, mut authors) = (Vec::new(), Vec::<i64>::new());
        for word in query.split_whitespace().map(str::to_ascii_lowercase) {
            let ids = match word.strip_prefix('@') {
                Some(name) => {
                    named.query_map(params![project, name], |r| r.get::<_, i64>(0))?.collect::<Result<Vec<_>, _>>()?
                }
                None => Vec::new(),
            };
            if ids.is_empty() { words.push(word) } else { authors.extend(ids) }
        }
        drop(named);
        // A post is one hit even when words span title, result and body. Each comment is a separate hit.
        // Of an author's post only the body is theirs: the moderator gives it its title and result.
        let mut stmt = conn.prepare_cached(
            "
            with words(w) as materialized (select value from json_each(?2)),
            authors(a) as materialized (select value from json_each(?3)),
            posts as (
                select id,n,title,result,body,author,active_at,
                    case when exists (select 1 from authors) then 0
                         when exists (select 1 from words where instr(lower(p.title),w)) then 2
                         when exists (select 1 from words where instr(lower(p.result),w)) then 1
                         else 0 end rank
                from post p where project=?1 and (?4 is null or p.section=?4) and not exists (
                    select 1 from words where instr(lower(p.title),w)=0 and
                      instr(lower(coalesce(p.result,'')),w)=0 and instr(lower(p.body),w)=0)
                  and (not exists (select 1 from authors) or (author in (select a from authors) and not exists (
                    select 1 from words where instr(lower(p.body),w)=0)))
            ),
            hits(post,n,comment,author,text,rank,stamp) as (
                select id,n,null,author,case rank when 2 then title when 1 then result else body end,rank,active_at from posts
                union all
                select p.id,p.n,c.id,c.author,c.body,0,c.created_at from post p join comment c on c.post=p.id
                where p.project=?1 and (?4 is null or p.section=?4)
                  and not exists (select 1 from words where instr(lower(c.body),w)=0)
                  and (not exists (select 1 from authors) or c.author in (select a from authors))
            )
            select post,n,comment,(select name from member where id=hits.author),text from hits
            order by rank desc,stamp desc,post desc,comment desc limit 51
        ",
        )?;
        let mut hits = stmt
            .query_map(
                params![
                    project,
                    serde_json::json!(words).to_string(),
                    serde_json::json!(authors).to_string(),
                    section,
                ],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, String>(4)?)),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        if hits.is_empty() {
            let items = near::near(&conn, project, &words, &authors, section)?;
            return Ok(Hits { near: !items.is_empty(), items, more: false });
        }
        drop(conn);
        let more = hits.len() > FIND_LIMIT;
        hits.truncate(FIND_LIMIT);
        Ok(Hits {
            items: hits
                .into_iter()
                .map(|(post, n, comment, by, text)| Hit {
                    n,
                    found: Found { post, comment, by, text: snippet(&text, &words) },
                })
                .collect(),
            more,
            near: false,
        })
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
            insert into project (id,rev,name,path,sections) values (1,1,'One','/one','[]'),(2,1,'Two','/two','[]');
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
        let hits = store.find(Id(1), "位图  rEaDy", None).unwrap();
        eprintln!("5000 comments, two words: {:?}", start.elapsed());
        let ids: Vec<_> = hits.items.iter().map(|h| (h.n, h.found.comment)).collect();
        assert_eq!(ids, [(1, None), (2, None), (3, Some(Id(5000))), (3, Some(Id(4999))), (3, None)]);
        assert!(!hits.more);
        assert_eq!(hits.items[2].found.text, "…READY 水位图 100%_");
        assert_eq!(store.find(Id(1), "#1", None).unwrap().items[0].found.post, Id(2));
        assert!(store.find(Id(1), "#4", None).unwrap().items.is_empty());
        assert!(store.find(Id(2), "ready", None).unwrap().items.is_empty());
        assert_eq!(store.find(Id(1), "%_", None).unwrap().items.len(), 2);
        let many = store.find(Id(1), "条评论", None).unwrap();
        assert_eq!(many.items.len(), 50);
        assert!(many.more);
        assert!(store.find(Id(1), " \t", None).unwrap().items.is_empty());
    }

    #[test]
    fn finds_what_a_member_said() {
        let store = Store::memory();
        store
            .conn()
            .execute_batch(
                "
            insert into project (id,rev,name,path,sections) values (1,1,'One','/one','[]'),(2,1,'Two','/two','[]');
            insert into post(id,rev,key,project,n,title,result,body,created_at,active_at) values
                (1,1,'a',1,1,'Colours','Ready','The dark ones',1,1),(3,1,'c',2,1,'Other',null,'x',1,1);
            insert into member(id,rev,project,name,form,engine,post) values
                (1,1,1,'Gem','','claude',null),(2,1,1,'cody','','claude',null),
                (3,1,1,'gem','','claude',1),(4,1,2,'gem','','claude',null);
            insert into post(id,rev,key,project,n,title,result,body,author,created_at,active_at) values
                (2,1,'b',1,2,'Icons','Ready','They blur',1,2,2);
            insert into comment(id,rev,key,post,author,body,created_at) values
                (1,1,'',1,1,'Dark edges blur',3),(2,1,'',1,2,'Dark edges are fine',4),
                (3,1,'',1,null,'@gem dark? me@home',5),(4,1,'',1,3,'Not dark',6),(5,1,'',3,4,'Dark too',7);
        ",
            )
            .unwrap();
        let find = |q: &str| -> Vec<_> {
            let hits = store.find(Id(1), q, None).unwrap();
            hits.items.into_iter().map(|h| (h.n, h.found.comment.map(|c| c.0), h.found.by)).collect()
        };
        let (gem, helper, cody) = (Some("Gem".to_owned()), Some("gem".to_owned()), Some("cody".to_owned()));
        assert_eq!(find("@gem dark"), [(1, Some(4), helper.clone()), (1, Some(1), gem.clone())]);
        assert_eq!(find("BLUR @GEM"), [(1, Some(1), gem.clone()), (2, None, gem.clone())]);
        // the title and the result are not theirs
        assert!(find("@gem icons").is_empty() && find("@gem ready").is_empty());
        // all of it, newest first
        assert_eq!(find("@gem"), [(1, Some(4), helper), (1, Some(1), gem.clone()), (2, None, gem.clone())]);
        assert_eq!(find("@gem @cody edges"), [(1, Some(2), cody), (1, Some(1), gem.clone())]);
        // without a member of that name, and without `@`, they are words
        assert_eq!(find("@home"), [(1, Some(3), None)]);
        assert_eq!(find("gem"), [(1, Some(3), None)]);
        assert_eq!(find("#2"), [(2, None, gem)]);
    }

    #[test]
    fn filters_by_section_and_reports_more_accurately() {
        let store = Store::memory();
        store
            .conn()
            .execute_batch(
                "
            insert into project (id,rev,name,path,sections) values (1,1,'One','/one','Feature\nIssue');
            insert into post(id,rev,key,project,n,title,section,result,body,created_at,active_at) values
                (1,1,'a',1,1,'Bug alpha','Issue',null,'shared word',1,1),
                (2,1,'b',1,2,'Feat beta','Feature',null,'shared word',2,2),
                (3,1,'c',1,3,'Unfiled gamma',null,null,'shared word',3,3);
            with recursive series(n) as (values(1) union all select n+1 from series where n<49)
            insert into comment(id,rev,key,post,body,created_at)
                select n,1,'',1,'shared comment',n from series;
            with recursive more_series(n) as (values(50) union all select n+1 from more_series where n<60)
            insert into comment(id,rev,key,post,body,created_at)
                select n,1,'',2,'shared comment',n from more_series;
        ",
            )
            .unwrap();
        // All sections: 3 posts + 60 comments -> >50 -> more=true
        let all = store.find(Id(1), "shared", None).unwrap();
        assert_eq!(all.items.len(), 50);
        assert!(all.more);

        // Issue section: 1 post + 49 comments = exact 50 -> more=false
        let exact = store.find(Id(1), "shared", Some("Issue")).unwrap();
        assert_eq!(exact.items.len(), 50);
        assert!(!exact.more);
        assert!(exact.items.iter().all(|h| h.found.post == Id(1)));

        // Feature section: 1 post + 11 comments = 12 -> more=false
        let feat = store.find(Id(1), "shared", Some("Feature")).unwrap();
        assert_eq!(feat.items.len(), 12);
        assert!(!feat.more);
        assert!(feat.items.iter().all(|h| h.found.post == Id(2)));

        // #N also respects section filter
        assert_eq!(store.find(Id(1), "#1", Some("Issue")).unwrap().items.len(), 1);
        assert!(store.find(Id(1), "#1", Some("Feature")).unwrap().items.is_empty());
    }

    #[test]
    fn shows_the_posts_most_alike_when_nothing_fits() {
        let store = Store::memory();
        store
            .conn()
            .execute_batch(
                "
            insert into project (id,rev,name,path,sections) values (1,1,'One','/one','Feature\nIssue'),(2,1,'Two','/two','');
            insert into post(id,rev,key,project,n,title,section,result,body,created_at,active_at) values
                (1,1,'a',1,1,'关窗口收进托盘，照常通知','Feature',null,'',1,1),
                (2,1,'b',1,2,'深色下成员头像边缘发糊','Issue','重做了','',2,2),
                (3,1,'c',1,3,'Notifications on the Mac','Issue',null,'',3,3),
                (4,1,'d',1,4,'长帖打开速度','Issue',null,'',4,4),
                (5,1,'e',1,5,'别的事',null,null,'',5,5),
                (6,1,'f',2,1,'头像',null,null,'',6,6);
            insert into member(id,rev,project,name,form,engine) values (1,1,1,'gem','','claude');
            insert into comment(id,rev,key,post,author,body,created_at) values
                (1,1,'',5,1,'先说别的。' || char(10) || '顺便看了头像的大小',7),(2,1,'',4,null,'头像呢',8);
        ",
            )
            .unwrap();
        let find = |q: &str, section| {
            let hits = store.find(Id(1), q, section).unwrap();
            let found: Vec<_> = hits.items.iter().map(|h| (h.n, h.found.comment.map(|c| c.0))).collect();
            assert!(!hits.more);
            (hits.near, found)
        };
        // the title first; a post is there once, by its comment when only that is alike
        assert_eq!(find("头像 模糊", None), (true, vec![(2, None), (5, Some(1)), (4, Some(2))]));
        assert_eq!(find("关窗 提醒", None), (true, vec![(1, None)]));
        // written without a space, and another form of a word
        assert_eq!(find("头像模糊", Some("Issue")), (true, vec![(2, None), (4, Some(2))]));
        assert_eq!(find("mac NOTIFICATION sound", None), (true, vec![(3, None)]));
        // what holds a sentence together is not alike by itself
        assert_eq!(find("头像怎么有点糊了", None), (true, vec![(2, None), (5, Some(1)), (4, Some(2))]));
        assert_eq!(find("别怎么的了", None), (false, vec![]));
        // only the beginning of a word is alike
        assert_eq!(find("tification x", None), (false, vec![]));
        // what fits whole stays alone
        assert_eq!(find("头像 发糊", None), (false, vec![(2, None)]));
        // of a member only what they wrote
        assert_eq!(find("@gem 头像 模糊", None), (true, vec![(5, Some(1))]));
        assert_eq!(find("@gem 托盘", None), (false, vec![]));
        for nothing in ["菜谱", "#77", "?!", "糊涂"] {
            assert_eq!(find(nothing, None), (false, vec![]), "{nothing}");
        }
        let hits = store.find(Id(1), "@gem 头像 模糊", None).unwrap();
        let found = &hits.items[0].found;
        assert_eq!((found.by.as_deref(), found.text.as_str()), (Some("gem"), "…顺便看了头像的大小"));
    }
}
