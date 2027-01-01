use super::*;

/// As Claude Code 2.1.351 sent it to the permission prompt tool.
fn claude_input() -> Value {
    json!({ "questions": [{
        "question": "Which price range should I use for a listing priced $25-100?",
        "header": "Price range",
        "options": [
            { "label": "$26-50", "description": "Use the $26-50 range." },
            { "label": "$51-100", "description": "Use the $51-100 range." }
        ],
        "multiSelect": false
    }]})
}

/// As Codex 0.166's app-server sent `item/tool/requestUserInput`.
fn codex_params() -> Value {
    json!({ "threadId": "t", "turnId": "u", "itemId": "call_1", "isBlocking": false, "questions": [{
        "id": "price_range", "header": "Price range",
        "question": "Which price range should I use for the listing?",
        "isOther": true, "isSecret": false,
        "options": [
            { "label": "$26-50 (Recommended)", "description": "The lower bracket." },
            { "label": "$51-100", "description": "The higher bracket." }
        ]
    }]})
}

#[test]
fn claude_questions_read_and_answer_by_their_text() {
    let qs = from_claude(&claude_input());
    assert_eq!(qs.len(), 1);
    assert_eq!(qs[0].options.len(), 2);
    assert!(!qs[0].multi);
    let out = claude_input_with(&qs);
    assert_eq!(
        out["answers"]["Which price range should I use for a listing priced $25-100?"],
        "$51-100"
    );
    // The questions are handed back as asked.
    assert_eq!(out["questions"], claude_input()["questions"]);
}

fn claude_input_with(qs: &[Question]) -> Value {
    super::claude_input(&claude_input(), qs, &["$51-100".to_string()])
}

#[test]
fn codex_questions_answer_by_id() {
    let p = codex_params();
    assert!(!codex_secret(&p));
    let qs = from_codex(&p);
    assert_eq!(qs[0].id, "price_range");
    assert_eq!(
        codex_result(&qs, &["$51-100".into()]),
        json!({ "answers": { "price_range": { "answers": ["$51-100"] } } })
    );
    let mut secret = p.clone();
    secret["questions"][0]["isSecret"] = json!(true);
    assert!(codex_secret(&secret));
}

/// The message is the ordinary choices block, so desk and phone draw it
/// and `show`'s own checks pass.
#[test]
fn each_question_is_a_valid_choices_block() {
    let q = &from_claude(&claude_input())[0];
    let args = show_args(q);
    let set = super::super::blocks::parse(&args).expect("a valid block set");
    assert!(super::super::blocks::asks(&set));
    assert_eq!(args["blocks"][0]["options"], json!(["$26-50", "$51-100"]));
    assert!(args["text"]
        .as_str()
        .unwrap()
        .contains("**$51-100**: Use the $51-100 range."));

    let mut multi = q.clone();
    multi.multi = true;
    multi.options.push(("$101+".into(), String::new()));
    let args = show_args(&multi);
    assert!(args["text"]
        .as_str()
        .unwrap()
        .ends_with("Pick one, or type several."));
    assert!(super::super::blocks::parse(&args).is_ok());

    // Long labels are cut to what a choice holds, and more than six dropped.
    let mut many = q.clone();
    many.options = (0..9)
        .map(|i| (format!("{i}{}", "x".repeat(200)), String::new()))
        .collect();
    let args = show_args(&many);
    assert!(super::super::blocks::parse(&args).is_ok());
    assert_eq!(args["blocks"][0]["options"].as_array().unwrap().len(), 6);
}

/// A message is an answer only to a live turn's question in its own
/// conversation; a waiter left by a turn that ended never eats one.
#[test]
fn only_a_live_turns_question_takes_the_next_message() {
    assert!(!answer("q-none", "c1", "hi"));
    let (tx, mut rx) = oneshot::channel();
    WAITING
        .lock()
        .unwrap()
        .insert("q-dead".into(), (987_654, "c1".into(), tx));
    assert!(!answer("q-dead", "c1", "$51-100"));
    assert!(rx.try_recv().is_err());
    assert!(!WAITING.lock().unwrap().contains_key("q-dead"));
}
