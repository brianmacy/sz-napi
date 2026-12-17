//! NAPI wrapper for the Senzing v5 environment and its one session.
//!
//! Senzing v5 splits the v4 environment in two: the process-level environment (runtime settings,
//! product, configs) and sessions (one repository each, with the engine, config manager
//! and diagnostic). The JS `SzEnvironment` keeps the v4 shape: its constructor takes the combined
//! settings document, initializes the environment with the runtime groups and opens ONE session
//! with the session groups. Every engine, config manager and diagnostic runs on that session.
//!
//! The session is process-wide, like the environment: a second `new SzEnvironment(...)` in the
//! same process (another worker thread, say) with the same session settings shares it, so the
//! process holds one session (one set of datastore connections and one loaded config) per
//! repository, not one per `SzEnvironment` object.
//!
//! Logging is not part of the environment: it is the static `SzLogging` class (process-global
//! native state), and the environment uses whatever logging is configured.

use std::sync::{Arc, Mutex, MutexGuard};

use napi_derive::napi;
use sz_rust_sdk::core::SzSessionCore;
use sz_rust_sdk::core::environment::SzEnvironmentCore;
use sz_rust_sdk::error::SzError;
use sz_rust_sdk::traits::{SzEnvironment, SzSession};

use crate::config_manager::SzConfigManagerWrapper;
use crate::diagnostic::SzDiagnosticWrapper;
use crate::engine::SzEngineWrapper;
use crate::error::sz_error_to_napi;
use crate::product::SzProductWrapper;
use crate::settings::split_settings;

/// The process's environment and its one session.
struct Shared {
    env: Arc<SzEnvironmentCore>,
    session: Arc<SzSessionCore>,
    session_settings: String,
}

/// The process-wide environment and session; `None` before the first `new SzEnvironment` and
/// after `destroy()`.
static SHARED: Mutex<Option<Shared>> = Mutex::new(None);

fn lock_shared() -> MutexGuard<'static, Option<Shared>> {
    // A panic while holding the lock leaves the state as consistent as before it.
    SHARED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn destroyed_error() -> napi::Error {
    napi::Error::new(
        napi::Status::GenericFailure,
        "[SZ_ENVIRONMENT_DESTROYED] Environment has been destroyed",
    )
}

#[napi(js_name = "SzEnvironment")]
pub struct SzEnvironmentWrapper {
    inner: Option<Arc<SzEnvironmentCore>>,
    session: Option<Arc<SzSessionCore>>,
}

#[napi]
impl SzEnvironmentWrapper {
    /// Creates the process's environment and opens its session.
    ///
    /// `settings` is the combined settings document: the runtime groups (`PIPELINE`, ...)
    /// initialize the environment and the session groups (`SQL`, `HYBRID` and its clusters, `ER`,
    /// ...) open the session, named `module_name`. A second call in the same process returns the
    /// same environment and session when the settings match, and fails otherwise.
    ///
    /// There is no verbose flag: initialization sets native's default output to ERROR and the
    /// Legacy format unless the application configured logging first (with the static
    /// `SzLogging`); raise the level with `SzLogging.setDefaultLogLevel`.
    #[napi(constructor)]
    pub fn new(module_name: String, settings: String) -> napi::Result<Self> {
        let (runtime_settings, session_settings) =
            split_settings(&settings).map_err(sz_error_to_napi)?;
        let (env, session) = open_shared(&module_name, &runtime_settings, &session_settings)
            .map_err(sz_error_to_napi)?;
        Ok(Self {
            inner: Some(env),
            session: Some(session),
        })
    }

    /// Checks if the environment has been destroyed.
    #[napi]
    pub fn is_destroyed(&self) -> bool {
        self.inner.as_ref().is_none_or(|env| env.is_destroyed())
    }

    /// Destroys the environment, closing its session, and releases native resources.
    ///
    /// Every engine, config manager and diagnostic from it then fails with `SzSessionClosedError`.
    ///
    /// A call still in flight at `PIPELINE.SESSION_CLOSE_TIMEOUT_MS` fails the destroy with
    /// `SzRetryableError` (SENZ9832); nothing is dropped, so call `destroy()` again once the call
    /// returns. The session is never closed on its own (`SzSessionCore::close`): it is dropped only
    /// after a destroy succeeded, when its handle is already closed.
    #[napi]
    pub fn destroy(&mut self) -> napi::Result<()> {
        let env = self.inner.as_ref().ok_or_else(destroyed_error)?;
        let mut shared = lock_shared();
        env.destroy().map_err(sz_error_to_napi)?;
        if shared
            .as_ref()
            .is_some_and(|stored| Arc::ptr_eq(&stored.env, env))
        {
            shared.take();
        }
        self.session.take();
        self.inner.take();
        Ok(())
    }

    /// Reinitializes the session with a different configuration.
    #[napi]
    pub fn reinitialize(&self, config_id: i64) -> napi::Result<()> {
        self.get_session()?
            .reinitialize(config_id)
            .map_err(sz_error_to_napi)
    }

    /// Gets the session's active configuration ID.
    #[napi]
    pub fn get_active_config_id(&self) -> napi::Result<i64> {
        self.get_session()?
            .get_active_config_id()
            .map_err(sz_error_to_napi)
    }

    /// Gets the engine interface for entity resolution operations.
    #[napi]
    pub fn get_engine(&self) -> napi::Result<SzEngineWrapper> {
        let engine = self.get_session()?.get_engine().map_err(sz_error_to_napi)?;
        Ok(SzEngineWrapper::from_inner(engine))
    }

    /// Gets the configuration manager interface.
    #[napi]
    pub fn get_config_manager(&self) -> napi::Result<SzConfigManagerWrapper> {
        let env = self.get_inner()?;
        let config_manager = self
            .get_session()?
            .get_config_manager()
            .map_err(sz_error_to_napi)?;
        Ok(SzConfigManagerWrapper::from_inner(
            Arc::clone(env),
            config_manager,
        ))
    }

    /// Gets the diagnostic interface for system monitoring.
    #[napi]
    pub fn get_diagnostic(&self) -> napi::Result<SzDiagnosticWrapper> {
        let diagnostic = self
            .get_session()?
            .get_diagnostic()
            .map_err(sz_error_to_napi)?;
        Ok(SzDiagnosticWrapper::from_inner(diagnostic))
    }

    /// Gets the product interface for version and license information.
    #[napi]
    pub fn get_product(&self) -> napi::Result<SzProductWrapper> {
        let product = self.get_inner()?.get_product().map_err(sz_error_to_napi)?;
        Ok(SzProductWrapper::from_inner(product))
    }
}

impl SzEnvironmentWrapper {
    /// The environment, or an error once destroyed.
    fn get_inner(&self) -> napi::Result<&Arc<SzEnvironmentCore>> {
        match &self.inner {
            Some(env) if !env.is_destroyed() => Ok(env),
            _ => Err(destroyed_error()),
        }
    }

    /// The session, or an error once the environment is destroyed.
    fn get_session(&self) -> napi::Result<&SzSessionCore> {
        self.get_inner()?;
        self.session.as_deref().ok_or_else(destroyed_error)
    }
}

/// Returns the process's environment and session, creating them on first use.
fn open_shared(
    module_name: &str,
    runtime_settings: &str,
    session_settings: &str,
) -> Result<(Arc<SzEnvironmentCore>, Arc<SzSessionCore>), SzError> {
    let mut shared = lock_shared();
    if let Some(existing) = shared.as_ref()
        && !existing.env.is_destroyed()
    {
        if existing.session_settings != session_settings {
            return Err(SzError::configuration(
                "Cannot open a second session: this SDK opens one session per process, and the \
                 active SzEnvironment's session uses different session settings (SQL, ...)",
            ));
        }
        // Refuses a change of runtime settings.
        let env = SzEnvironmentCore::get_instance(module_name, runtime_settings)?;
        return Ok((env, Arc::clone(&existing.session)));
    }
    let env = SzEnvironmentCore::get_instance(module_name, runtime_settings)?;
    let session = Arc::new(
        env.session_builder()
            .name(module_name)
            .settings(session_settings)
            .open()?,
    );
    *shared = Some(Shared {
        env: Arc::clone(&env),
        session: Arc::clone(&session),
        session_settings: session_settings.to_string(),
    });
    Ok((env, session))
}
