use super::*;

#[tokio::test(flavor = "multi_thread")]
async fn stop_while_a_steer_has_no_reply() {
    let temp = home();
    let home = temp.path();
    let mut run = run(home, Start::Tell { engine_ref: None, news: String::new(), whole: "wait".into() });
    run.hear(Report::Says("Working".into())).await;
    run.news("unanswered");
    let calls = home.join("project/calls");
    tokio::time::timeout(Duration::from_secs(5), async {
        while !std::fs::read_to_string(&calls).unwrap().contains("steer unanswered") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    run.inbox.send(Incoming::Stop).unwrap();
    let end = tokio::time::timeout(Duration::from_secs(5), &mut run.task).await;
    if let Some(holder) = Held::find(&home.join("session")).await {
        holder.end(&home.join("session")).await;
    }
    end.expect("stop waited for the steer to be acknowledged").unwrap().unwrap();
    assert!(!run.reports.lock().unwrap().contains(&Report::Took(vec![1])));
}
