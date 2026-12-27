//! A member's figure: the person the app draws for it (design/people), kept for the project, so that
//! nobody's face changes when it is renamed or others come and go. A thread's rows have their person's.

use anyhow::Result;
use rusqlite::{Connection, params};

const LEAD: &str = "lin";
/// The others' figures, in the order the app has them (apps/gui/src/design/figures.ts).
const MEMBERS: &[&str] = &["bo", "chen", "dawei", "fang", "hao", "jun", "mei", "rui", "tao", "xiaoyu", "yan"];

/// Whether there is a figure of this name. Anyone may have any, also one that somebody else has.
pub fn known(figure: &str) -> bool {
    figure == LEAD || MEMBERS.contains(&figure)
}

/// The figure a new member gets: one that nobody has for as long as there is one, then one that the
/// fewest have. The same choice as the app's `figureFor`, which drew the faces before they were kept.
fn figure_for(project: i64, name: &str, taken: &[String]) -> &'static str {
    let times = |f: &str| taken.iter().filter(|t| *t == f).count();
    let least = MEMBERS.iter().map(|f| times(f)).min().unwrap_or_default();
    let pool: Vec<_> = MEMBERS.iter().filter(|f| times(f) == least).collect();
    let hash = format!("{project}:{name}").chars().fold(7u32, |h, c| h.wrapping_mul(31).wrapping_add(c as u32));
    pool[hash as usize % pool.len()]
}

/// Gives a figure to everyone on a team who has none, in the order they joined: a new member, one who
/// was dismissed before figures were kept, and those an older version added.
pub(super) fn fill(conn: &Connection) -> Result<()> {
    let mut st = conn.prepare(
        "SELECT id, group_id, name, is_lead FROM members WHERE person IS NULL AND removed = 0 AND figure = ''
         ORDER BY id",
    )?;
    let without: Vec<(i64, i64, String, bool)> =
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
    for (id, project, name, is_lead) in without {
        let mut st = conn.prepare_cached("SELECT figure FROM members WHERE group_id = ? AND removed = 0")?;
        let taken: Vec<String> = st.query_map([project], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let figure = if is_lead { LEAD } else { figure_for(project, &name, &taken) };
        conn.execute("UPDATE members SET figure = ? WHERE id = ?", params![figure, id])?;
    }
    conn.execute(
        "UPDATE members SET figure = (SELECT p.figure FROM members p WHERE p.id = members.person)
         WHERE figure = '' AND person IN (SELECT id FROM members WHERE figure != '')",
        [],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::store::schema::migrate;
    use crate::store::{MemberConfig, Store};

    fn cfg() -> MemberConfig {
        MemberConfig { engine: Some("claude".into()), ..Default::default() }
    }
    fn faces(s: &Store, group: i64) -> Vec<(String, String)> {
        s.members(group).unwrap().into_iter().map(|m| (m.name, m.figure)).collect()
    }

    #[test]
    fn every_figure_has_its_pictures() {
        let people = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../design/people");
        for f in MEMBERS.iter().chain([&LEAD]) {
            assert!(people.join(format!("{f}-head.webp")).exists(), "{f}");
        }
    }

    /// The app chose the faces until now: the same names get the same ones here (the app's own test,
    /// design/figures.test.ts, has this list too).
    #[test]
    fn the_team_of_today_keeps_its_faces() {
        let s = Store::memory();
        let g = s.create_group("g", "/p").unwrap();
        assert_eq!(g.id, 1);
        s.create_member(1, "lead", true, &cfg()).unwrap();
        let names = "mira otto kai iris rex 小雨 tess june remy theo lumen kite wanda";
        for n in names.split(' ') {
            s.create_member(1, n, false, &cfg()).unwrap();
        }
        let thread = s.begin_thread(1, "Footer", true, None).unwrap().id;
        let made = faces(&s, 1);
        let line = made.iter().map(|(_, f)| f.as_str()).collect::<Vec<_>>().join(" ");
        assert_eq!(line, "lin dawei fang tao jun xiaoyu mei bo rui chen hao yan rui tao");

        // an older version's database: nobody has one yet
        s.conn.execute_batch("ALTER TABLE members DROP COLUMN figure").unwrap();
        migrate(&s.conn).unwrap();
        assert_eq!((faces(&s, 1), faces(&s, thread)), (made.clone(), made));
    }

    #[test]
    fn a_face_stays_whoever_comes_and_goes() {
        let s = Store::memory();
        let g = s.create_group("g", "/p").unwrap().id;
        s.create_member(g, "lead", true, &cfg()).unwrap();
        let [mira, kai] = ["mira", "kai"].map(|n| s.create_member(g, n, false, &cfg()).unwrap());
        let thread = s.begin_thread(g, "Footer", true, None).unwrap().id;
        s.remove_member(mira.id, "boss").unwrap();
        s.rename_member(kai.id, "noa").unwrap();
        migrate(&s.conn).unwrap();
        for place in [g, thread] {
            assert_eq!(s.member_by_name(place, "noa").unwrap().figure, kai.figure);
        }
        assert_eq!(s.restore_member(g, mira.id).unwrap().figure, mira.figure);

        // an older version adds one, and knows no figures: the next start gives it a free one
        s.conn
            .execute("INSERT INTO members (group_id, name, engine, created_at) VALUES (?, 'rex', 'claude', '')", [g])
            .unwrap();
        s.place_everywhere(s.member_by_name(g, "rex").unwrap().id).unwrap();
        migrate(&s.conn).unwrap();
        let rex = s.member_by_name(g, "rex").unwrap().figure;
        assert!(!rex.is_empty() && ![&mira.figure, &kai.figure].contains(&&rex), "{rex}");
        assert_eq!(s.member_by_name(thread, "rex").unwrap().figure, rex);

        // dismissed before figures were kept: it gets one when it comes back
        s.remove_member(mira.id, "boss").unwrap();
        s.conn.execute("UPDATE members SET figure = '' WHERE id = ?", [mira.id]).unwrap();
        assert!(!s.restore_member(g, mira.id).unwrap().figure.is_empty());
    }
}
