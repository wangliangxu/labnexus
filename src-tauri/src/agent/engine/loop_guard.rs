use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

// Compare complete tool rounds, ignoring provider call IDs and volatile tracebacks.
// Keep hashes only: tool output can contain large datasets and sensitive data.
#[derive(Default)]
pub(super) struct LoopGuard {
    round: DefaultHasher,
    recent: Vec<u64>,
}

impl LoopGuard {
    pub fn record(&mut self, tool: &str, args: &serde_json::Value, output: &str, failed: bool) {
        (tool, failed).hash(&mut self.round);
        if failed {
            output.split("\nTraceback:").next().hash(&mut self.round);
        } else {
            args.to_string().hash(&mut self.round);
            output.hash(&mut self.round);
        }
    }

    pub fn repeated(&mut self) -> bool {
        self.recent.push(std::mem::take(&mut self.round).finish());
        if self.recent.len() > 9 {
            self.recent.remove(0);
        }
        let n = self.recent.len();
        (1..=3).any(|period| {
            n >= 3 * period
                && self.recent[n - 3 * period..n - period] == self.recent[n - 2 * period..]
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stops_three_repetitions_but_allows_changing_results() {
        let mut guard = LoopGuard::default();
        for i in 0..10 {
            guard.record("read", &json!({}), &i.to_string(), false);
            assert!(!guard.repeated());
        }
        for i in 0..6 {
            guard.record("read", &json!({"path": i%2}), "same", false);
            assert_eq!(guard.repeated(), i == 5);
        }
    }

    #[test]
    fn repeated_failure_ignores_code_and_traceback_changes() {
        let mut guard = LoopGuard::default();
        for i in 0..3 {
            guard.record(
                "execute",
                &json!({"code":i}),
                &format!("NameError: x\nTraceback: {i}"),
                true,
            );
            assert_eq!(guard.repeated(), i == 2);
        }
    }
}
