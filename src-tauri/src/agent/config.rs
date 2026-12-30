//! LabNexus — AI Provider configuration management.
//!
//! Stores and loads configuration from `~/.labnexus/config/ai.json`.
//! Supports Hybrid LLM strategy: Remote API (OpenAI / DeepSeek) & Local Ollama / llama.cpp.

use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

const KEYCHAIN_SERVICE: &str = "com.labnexus.ai";
const KEYCHAIN_ACCOUNT: &str = "remote-api-key";
pub const REDACTED_API_KEY: &str = "••••••••";
static CONFIG_WRITE: Mutex<()> = Mutex::new(());

#[derive(Default)]
struct SavedApiKey(OnceLock<Result<Option<String>, String>>);

impl std::fmt::Debug for SavedApiKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SavedApiKey")
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TurnLimits {
    pub review: usize,
    pub enhanced: usize,
    pub auto: usize,
}

impl Default for TurnLimits {
    fn default() -> Self {
        Self {
            review: 20,
            enhanced: 50,
            auto: 100,
        }
    }
}

impl TurnLimits {
    pub fn for_mode(&self, mode: super::ExecutionMode) -> usize {
        use super::ExecutionMode::*;
        match mode {
            Review => self.review,
            Enhanced => self.enhanced,
            Auto => self.auto,
        }
    }
}

/// Top-level AI configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfig {
    #[serde(skip)]
    saved_api_key: Option<Arc<SavedApiKey>>,
    /// Active provider: "remote" | "ollama"
    pub provider: String,
    pub remote: RemoteApiConfig,
    pub ollama: OllamaConfig,
    #[serde(default)]
    pub resilience: ResilienceConfig,
    #[serde(default)]
    pub turn_limits: TurnLimits,
    #[serde(default)]
    pub network: super::network::AiNetworkConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteApiConfig {
    pub enabled: bool,
    pub api_key: String,
    #[serde(default = "default_auth_mode")]
    pub auth_mode: String,
    #[serde(default = "default_chatgpt_model")]
    pub chatgpt_model: String,
    #[serde(default)]
    pub chatgpt_profile_id: String,
    #[serde(default = "default_api_format")]
    pub api_format: String, // "responses" | "chat_completions"
    pub base_url: String, // e.g. "https://api.deepseek.com" or "https://api.openai.com/v1"
    #[serde(default = "default_chat_model")]
    pub chat_model: String, // e.g. "deepseek-flash" or "deepseek-chat" or "gpt-4.1"
    #[serde(default)]
    pub reasoning_model: String, // e.g. "deepseek-reasoner"
    pub temperature: f32,
    pub top_p: f32,
    pub timeout_seconds: u64,
    #[serde(default = "default_remote_context_tokens")]
    pub context_window_tokens: u32,
    #[serde(default = "default_remote_output_tokens")]
    pub max_output_tokens: u32,
    #[serde(default = "default_thinking_mode")]
    pub thinking_mode: String, // "auto" | "enabled" | "disabled"
    #[serde(default = "default_reasoning_effort")]
    pub reasoning_effort: String, // "low" | "medium" | "high" | "max"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaConfig {
    pub enabled: bool,
    pub base_url: String,   // e.g. "http://127.0.0.1:11434"
    pub chat_model: String, // e.g. "qwen2.5-coder:7b"
    pub temperature: f32,
    pub top_p: f32,
    pub timeout_seconds: u64,
    #[serde(default = "default_ollama_context_tokens")]
    pub context_window_tokens: u32,
    #[serde(default = "default_output_tokens")]
    pub max_output_tokens: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResilienceConfig {
    pub fallback_enabled: bool,
    pub max_retries: u32,
    pub retry_base_delay_ms: u64,
    pub circuit_breaker_threshold: u32,
    pub circuit_breaker_cooldown_seconds: u64,
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            saved_api_key: None,
            provider: "remote".to_string(),
            remote: RemoteApiConfig::default(),
            ollama: OllamaConfig::default(),
            resilience: ResilienceConfig::default(),
            turn_limits: TurnLimits::default(),
            network: super::network::AiNetworkConfig::default(),
        }
    }
}

impl Default for RemoteApiConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            api_key: "".to_string(),
            auth_mode: default_auth_mode(),
            chatgpt_model: default_chatgpt_model(),
            chatgpt_profile_id: String::new(),
            api_format: default_api_format(),
            base_url: "https://api.deepseek.com".to_string(),
            chat_model: default_chat_model(),
            reasoning_model: "".to_string(),
            temperature: 1.0,
            top_p: 0.95,
            timeout_seconds: 300,
            context_window_tokens: default_remote_context_tokens(),
            max_output_tokens: default_remote_output_tokens(),
            thinking_mode: default_thinking_mode(),
            reasoning_effort: default_reasoning_effort(),
        }
    }
}

impl Default for OllamaConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "http://127.0.0.1:11434".to_string(),
            chat_model: "qwen2.5-coder:7b".to_string(),
            temperature: 0.2,
            top_p: 0.9,
            timeout_seconds: 120,
            context_window_tokens: default_ollama_context_tokens(),
            max_output_tokens: default_output_tokens(),
        }
    }
}

impl Default for ResilienceConfig {
    fn default() -> Self {
        Self {
            fallback_enabled: true,
            max_retries: 2,
            retry_base_delay_ms: 500,
            circuit_breaker_threshold: 3,
            circuit_breaker_cooldown_seconds: 30,
        }
    }
}

fn default_auth_mode() -> String {
    "api_key".into()
}
fn default_chat_model() -> String {
    "deepseek-flash".into()
}
fn default_chatgpt_model() -> String {
    "gpt-6.1-sol".into()
}

fn default_api_format() -> String {
    "responses".to_string()
}

fn default_remote_context_tokens() -> u32 {
    1_048_576
}

fn default_remote_output_tokens() -> u32 {
    65_536
}

fn default_thinking_mode() -> String {
    "auto".to_string()
}

fn default_reasoning_effort() -> String {
    "high".to_string()
}

fn default_ollama_context_tokens() -> u32 {
    16_384
}

fn default_output_tokens() -> u32 {
    4_096
}

/// Resolve the path to `~/.labnexus/config/ai.json`.
pub fn get_config_path() -> PathBuf {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    let mut path = PathBuf::from(home);
    path.push(".labnexus");
    path.push("config");
    path.push("ai.json");
    path
}

/// Load AI configuration from disk. Returns default if file is missing or invalid.
pub fn read_ai_config() -> AiConfig {
    let path = get_config_path();
    if !path.exists() {
        AiConfig::default()
    } else {
        match fs::read_to_string(&path) {
            Ok(content) => match serde_json::from_str(&content) {
                Ok(config) => match validate_ai_config(&config) {
                    Ok(()) => config,
                    Err(error) => {
                        log::warn!("Invalid AI config in {:?}: {}. Using default.", path, error);
                        AiConfig::default()
                    }
                },
                Err(e) => {
                    log::warn!(
                        "Failed to parse AI config from {:?}: {}. Using default.",
                        path,
                        e
                    );
                    AiConfig::default()
                }
            },
            Err(e) => {
                log::warn!(
                    "Failed to read AI config from {:?}: {}. Using default.",
                    path,
                    e
                );
                AiConfig::default()
            }
        }
    }
}

pub fn load_ai_config() -> AiConfig {
    let mut config = read_ai_config();
    config.saved_api_key = Some(Arc::new(SavedApiKey::default()));
    config
}

impl AiConfig {
    pub fn remote_api_key(&self) -> Result<&str, AppError> {
        let Some(saved) = &self.saved_api_key else {
            return Ok(&self.remote.api_key);
        };
        saved
            .0
            .get_or_init(|| {
                if self.remote.api_key.is_empty() {
                    return load_keychain_api_key();
                }
                // Migrate a legacy plaintext key only when the provider actually needs it.
                if let Err(error) = self.migrate_plaintext_api_key() {
                    log::warn!("Could not migrate the saved API key: {error}");
                }
                Ok(Some(self.remote.api_key.clone()))
            })
            .as_ref()
            .map(|value| value.as_deref().unwrap_or_default())
            .map_err(|error| AppError::Agent(format!("Could not read the saved API key: {error}")))
    }

    fn migrate_plaintext_api_key(&self) -> Result<(), String> {
        let _guard = CONFIG_WRITE
            .lock()
            .map_err(|_| "AI configuration lock failed")?;
        let mut stored = read_ai_config();
        if stored.remote.api_key == self.remote.api_key {
            save_keychain_api_key(&stored.remote.api_key)?;
            stored.remote.api_key.clear();
            write_config_file(&stored).map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

pub fn ai_api_key_is_saved() -> Result<bool, String> {
    crate::secrets::has_secret(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
}

/// Save AI configuration to disk.
pub fn save_ai_config(config: &AiConfig) -> Result<(), AppError> {
    validate_ai_config(config)?;
    let _guard = CONFIG_WRITE
        .lock()
        .map_err(|_| AppError::Agent("AI configuration lock failed".into()))?;
    let mut disk_config = config.clone();
    if config.remote.api_key == REDACTED_API_KEY {
        disk_config.remote.api_key = read_ai_config().remote.api_key;
        return write_config_file(&disk_config);
    }
    match save_keychain_api_key(&config.remote.api_key) {
        Ok(()) => disk_config.remote.api_key.clear(),
        #[cfg(not(target_os = "linux"))]
        Err(error) => {
            return Err(AppError::Agent(format!(
                "Could not save the API key: {error}"
            )))
        }
        // Headless Linux without a Secret Service: keep the key in the 0600 config file.
        #[cfg(target_os = "linux")]
        Err(error) => log::warn!(
            "Credential store unavailable, API key kept in local config file: {}",
            error
        ),
    }
    write_config_file(&disk_config)
}

fn write_config_file(config: &AiConfig) -> Result<(), AppError> {
    let path = get_config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            AppError::Agent(format!(
                "Failed to create config directory {:?}: {}",
                parent, e
            ))
        })?;
    }
    let content = serde_json::to_string_pretty(config)
        .map_err(|e| AppError::Serialization(format!("Failed to serialize AI config: {}", e)))?;
    let temp_path = path.with_extension("json.tmp");
    fs::write(&temp_path, content).map_err(|e| {
        AppError::Agent(format!(
            "Failed to write temporary AI config {:?}: {}",
            temp_path, e
        ))
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600)).map_err(|e| {
            AppError::Agent(format!(
                "Failed to secure AI config permissions {:?}: {}",
                temp_path, e
            ))
        })?;
    }
    fs::rename(&temp_path, &path)
        .map_err(|e| AppError::Agent(format!("Failed to replace AI config {:?}: {}", path, e)))?;
    Ok(())
}

fn load_keychain_api_key() -> Result<Option<String>, String> {
    crate::secrets::load_secret(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
}

fn save_keychain_api_key(secret: &str) -> Result<(), String> {
    crate::secrets::save_secret(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, secret)
}

fn validate_ai_config(config: &AiConfig) -> Result<(), AppError> {
    let limits = &config.turn_limits;
    if [limits.review, limits.enhanced, limits.auto]
        .iter()
        .any(|n| !(1..=500).contains(n))
    {
        return Err(AppError::Agent(
            "Model turn limits must be between 1 and 500".into(),
        ));
    }
    config.network.validate()?;
    if config.provider != "remote" && config.provider != "ollama" {
        return Err(AppError::Agent(format!(
            "Unsupported AI provider '{}'",
            config.provider
        )));
    }
    for (name, base_url, model, temperature, top_p, timeout) in [
        (
            "remote",
            &config.remote.base_url,
            &config.remote.chat_model,
            config.remote.temperature,
            config.remote.top_p,
            config.remote.timeout_seconds,
        ),
        (
            "ollama",
            &config.ollama.base_url,
            &config.ollama.chat_model,
            config.ollama.temperature,
            config.ollama.top_p,
            config.ollama.timeout_seconds,
        ),
    ] {
        let parsed = url::Url::parse(base_url)
            .map_err(|error| AppError::Agent(format!("Invalid {} base URL: {}", name, error)))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(AppError::Agent(format!(
                "{} base URL must use http or https",
                name
            )));
        }
        if model.trim().is_empty() {
            return Err(AppError::Agent(format!(
                "{} chat model cannot be empty",
                name
            )));
        }
        if !(0.0..=2.0).contains(&temperature) || !(0.0..=1.0).contains(&top_p) {
            return Err(AppError::Agent(format!(
                "Invalid sampling settings for {} provider",
                name
            )));
        }
        if !(1..=600).contains(&timeout) {
            return Err(AppError::Agent(format!(
                "{} timeout must be between 1 and 600 seconds",
                name
            )));
        }
    }
    for (name, context, output) in [
        (
            "remote",
            config.remote.context_window_tokens,
            config.remote.max_output_tokens,
        ),
        (
            "ollama",
            config.ollama.context_window_tokens,
            config.ollama.max_output_tokens,
        ),
    ] {
        if !(2_048..=2_000_000).contains(&context) {
            return Err(AppError::Agent(format!(
                "{} context window must be between 2048 and 2000000 tokens",
                name
            )));
        }
        if output < 256 || output >= context {
            return Err(AppError::Agent(format!(
                "{} output budget must be at least 256 tokens and smaller than its context window",
                name
            )));
        }
    }
    if !matches!(
        config.remote.api_format.as_str(),
        "responses" | "chat_completions"
    ) {
        return Err(AppError::Agent("Unsupported remote API format".to_string()));
    }
    if !matches!(config.remote.auth_mode.as_str(), "api_key" | "chatgpt") {
        return Err(AppError::Agent(
            "Unsupported remote authentication mode".into(),
        ));
    }
    let model = if config.remote.auth_mode == "chatgpt" {
        if config.remote.chatgpt_model.trim().is_empty() {
            return Err(AppError::Agent(
                "Select a model available to your ChatGPT account".into(),
            ));
        }
        config.remote.chatgpt_model.trim().to_ascii_lowercase()
    } else {
        config.remote.chat_model.trim().to_ascii_lowercase()
    };
    if model.starts_with("gpt-6.1-sol") {
        if config.remote.thinking_mode == "disabled" {
            return Err(AppError::Agent(
                "GPT-6.1 Sol requires reasoning; use low effort for faster responses".to_string(),
            ));
        }
        if config.remote.context_window_tokens > 1_050_000
            || config.remote.max_output_tokens > 128_000
        {
            return Err(AppError::Agent(
                "GPT-6.1 Sol supports up to 1050000 context tokens and 128000 output tokens"
                    .to_string(),
            ));
        }
    }
    // Flash limits include reasoning tokens in the output budget.
    let remote_model = config.remote.chat_model.to_ascii_lowercase();
    if config.remote.auth_mode == "api_key"
        && remote_model.contains("deepseek")
        && remote_model.contains("flash")
        && (config.remote.context_window_tokens > 1_048_576
            || config.remote.max_output_tokens > 393_216)
    {
        return Err(AppError::Agent(
            "DeepSeek Flash supports up to 1048576 context tokens and 393216 output tokens"
                .to_string(),
        ));
    }
    if !matches!(
        config.remote.thinking_mode.as_str(),
        "auto" | "enabled" | "disabled"
    ) {
        return Err(AppError::Agent(format!(
            "Unsupported thinking mode '{}'",
            config.remote.thinking_mode
        )));
    }
    if !matches!(
        config.remote.reasoning_effort.as_str(),
        "low" | "medium" | "high" | "xhigh" | "max"
    ) {
        return Err(AppError::Agent(format!(
            "Unsupported reasoning effort '{}'",
            config.remote.reasoning_effort
        )));
    }
    if config.resilience.max_retries > 8
        || !(50..=60_000).contains(&config.resilience.retry_base_delay_ms)
        || !(1..=20).contains(&config.resilience.circuit_breaker_threshold)
        || !(1..=3_600).contains(&config.resilience.circuit_breaker_cooldown_seconds)
    {
        return Err(AppError::Agent(
            "Invalid provider resilience settings".to_string(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{validate_ai_config, AiConfig};

    #[test]
    fn turn_limits_support_legacy_settings_and_independent_modes() {
        use crate::agent::ExecutionMode::*;
        let mut json = serde_json::to_value(AiConfig::default()).unwrap();
        json.as_object_mut().unwrap().remove("turn_limits");
        let mut config: AiConfig = serde_json::from_value(json).unwrap();
        assert_eq!(
            [Review, Enhanced, Auto].map(|mode| config.turn_limits.for_mode(mode)),
            [20, 50, 100]
        );
        config.turn_limits.auto = 500;
        assert!(validate_ai_config(&config).is_ok());
        config.turn_limits.review = 0;
        assert!(validate_ai_config(&config).is_err());
        config.turn_limits.review = 1;
        config.turn_limits.enhanced = 501;
        assert!(validate_ai_config(&config).is_err());
    }

    #[test]
    fn rejects_unknown_provider() {
        let config = AiConfig {
            provider: "unknown".to_string(),
            ..Default::default()
        };
        assert!(validate_ai_config(&config).is_err());
    }

    #[test]
    fn flash_defaults_and_token_limits_are_validated() {
        let mut config = AiConfig::default();
        assert!(validate_ai_config(&config).is_ok());
        assert_eq!(config.remote.chat_model, "deepseek-flash");
        assert!(config.remote.reasoning_model.is_empty());
        config.remote.max_output_tokens = 393_216;
        assert!(validate_ai_config(&config).is_ok());
        config.remote.max_output_tokens += 1;
        assert!(validate_ai_config(&config).is_err());
        config.remote.max_output_tokens = 65_536;
        config.remote.context_window_tokens += 1;
        assert!(validate_ai_config(&config).is_err());
    }

    #[test]
    fn validates_sol_capabilities_and_api_format() {
        let mut config = AiConfig::default();
        config.remote.chat_model = "gpt-6.1-sol".into();
        config.remote.base_url = "https://api.openai.com/v1".into();
        config.remote.reasoning_effort = "xhigh".into();
        config.remote.context_window_tokens = 1_050_000;
        config.remote.max_output_tokens = 128_000;
        assert!(validate_ai_config(&config).is_ok());
        config.remote.thinking_mode = "disabled".into();
        assert!(validate_ai_config(&config).is_err());
        config.remote.thinking_mode = "auto".into();
        config.remote.max_output_tokens += 1;
        assert!(validate_ai_config(&config).is_err());
        config.remote.max_output_tokens = 65_536;
        config.remote.api_format = "invalid".into();
        assert!(validate_ai_config(&config).is_err());
    }

    #[test]
    fn older_config_receives_context_and_resilience_defaults() {
        let config: AiConfig = serde_json::from_value(serde_json::json!({
            "provider": "remote",
            "remote": {
                "enabled": true, "api_key": "", "base_url": "https://example.com/v1",
                "chat_model": "model", "reasoning_model": "reasoner",
                "temperature": 0.2, "top_p": 0.9, "timeout_seconds": 60
            },
            "ollama": {
                "enabled": false, "base_url": "http://127.0.0.1:11434",
                "chat_model": "model", "temperature": 0.2, "top_p": 0.9,
                "timeout_seconds": 120
            }
        }))
        .unwrap();
        assert_eq!(config.remote.context_window_tokens, 1_048_576);
        assert_eq!(config.remote.max_output_tokens, 65_536);
        assert_eq!(config.remote.api_format, "responses");
        assert_eq!(config.remote.auth_mode, "api_key");
        assert_eq!(config.remote.chatgpt_model, "gpt-6.1-sol");
        assert_eq!(config.remote.thinking_mode, "auto");
        assert_eq!(config.remote.reasoning_effort, "high");
        assert_eq!(config.ollama.context_window_tokens, 16_384);
        assert_eq!(config.resilience.max_retries, 2);
        assert_eq!(config.network.remote.mode, "system");
        assert_eq!(config.network.chatgpt.mode, "system");
    }
}
