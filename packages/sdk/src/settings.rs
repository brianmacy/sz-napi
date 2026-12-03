//! Splits a combined Senzing settings document into the v5 runtime and session documents.
//!
//! Senzing v5 initializes the environment with the runtime groups and opens each session with
//! the session groups; a group in the wrong tier is refused (SENZ9810). The split follows the
//! engine's own tiers (G2 `dev/data/settings_tiers.yaml`, which libSz compiles in and does not
//! expose): the session groups, plus every cluster group that `HYBRID` or
//! `SQL.DEFAULT_HYBRID_CLUSTER` names; every other group is runtime. Group names are compared
//! case-insensitively, as the engine does.

use serde_json::{Map, Value};
use sz_rust_sdk::error::{SzError, SzResult};

/// The closed session allow-list (`session_groups` in the engine's settings tiers).
const SESSION_GROUPS: [&str; 6] = ["SQL", "HYBRID", "DATA_ENCRYPTION", "ER", "LDR", "STORE"];

/// Returns `(runtime, session)` settings documents split from the combined `settings`.
pub fn split_settings(settings: &str) -> SzResult<(String, String)> {
    let document: Value = serde_json::from_str(settings)
        .map_err(|e| SzError::bad_input(format!("settings are not valid JSON: {e}")))?;
    let groups = document
        .as_object()
        .ok_or_else(|| SzError::bad_input("settings must be a JSON object"))?;
    let clusters = cluster_names(groups);
    let (mut runtime, mut session) = (Map::new(), Map::new());
    for (group, value) in groups {
        let upper = group.to_uppercase();
        let target = if SESSION_GROUPS.contains(&upper.as_str()) || clusters.contains(&upper) {
            &mut session
        } else {
            &mut runtime
        };
        target.insert(group.clone(), value.clone());
    }
    Ok((
        Value::Object(runtime).to_string(),
        Value::Object(session).to_string(),
    ))
}

/// The upper-cased cluster group names: every string value of `HYBRID`, and
/// `SQL.DEFAULT_HYBRID_CLUSTER`.
fn cluster_names(groups: &Map<String, Value>) -> Vec<String> {
    let group = |name: &str| {
        groups
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .and_then(|(_, value)| value.as_object())
    };
    let hybrid = group("HYBRID")
        .into_iter()
        .flat_map(|map| map.values().filter_map(Value::as_str));
    let default_cluster = group("SQL").into_iter().flat_map(|sql| {
        sql.iter()
            .filter(|(key, _)| key.eq_ignore_ascii_case("DEFAULT_HYBRID_CLUSTER"))
            .filter_map(|(_, value)| value.as_str())
    });
    hybrid
        .chain(default_cluster)
        .map(str::to_uppercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::split_settings;
    use serde_json::{Value, json};

    fn split(settings: Value) -> (Value, Value) {
        let (runtime, session) = split_settings(&settings.to_string()).unwrap();
        (
            serde_json::from_str(&runtime).unwrap(),
            serde_json::from_str(&session).unwrap(),
        )
    }

    #[test]
    fn test_runtime_and_session_groups_split() {
        let (runtime, session) = split(json!({
            "PIPELINE": {"CONFIGPATH": "/c"},
            "sql": {"CONNECTION": "sqlite3://na:na@/tmp/g2.db"},
            "ER": {"X": 1},
            "THRESHOLDS": {"Y": 2},
        }));
        assert_eq!(
            runtime,
            json!({"PIPELINE": {"CONFIGPATH": "/c"}, "THRESHOLDS": {"Y": 2}})
        );
        assert_eq!(
            session,
            json!({"sql": {"CONNECTION": "sqlite3://na:na@/tmp/g2.db"}, "ER": {"X": 1}})
        );
    }

    #[test]
    fn test_hybrid_cluster_groups_go_to_session() {
        let (runtime, session) = split(json!({
            "PIPELINE": {},
            "SQL": {"CONNECTION": "a", "DEFAULT_HYBRID_CLUSTER": "c2"},
            "HYBRID": {"RES_FEAT": "C1"},
            "C1": {"DB_1": "b"},
            "C2": {"DB_1": "c"},
        }));
        assert_eq!(runtime, json!({"PIPELINE": {}}));
        assert_eq!(session.as_object().unwrap().len(), 4);
    }

    #[test]
    fn test_invalid_settings_are_bad_input() {
        assert!(split_settings("not json").is_err());
        assert!(split_settings("[1]").is_err());
    }
}
