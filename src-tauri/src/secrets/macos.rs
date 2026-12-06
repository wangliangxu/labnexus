use std::{ptr, sync::Mutex};

use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use security_framework::access_control::{ProtectionMode, SecAccessControl};
use security_framework::base::Error;
use security_framework::passwords::{generic_password, AccessControlOptions, PasswordOptions};
use security_framework_sys::base::{errSecDuplicateItem, errSecItemNotFound as ITEM_NOT_FOUND};
use security_framework_sys::item::{
    kSecAttrAccessControl, kSecAttrAccount, kSecAttrService, kSecClass, kSecClassGenericPassword,
    kSecUseAuthenticationUI, kSecUseDataProtectionKeychain, kSecValueData,
};
use security_framework_sys::keychain_item::{
    SecItemAdd, SecItemCopyMatching, SecItemDelete, SecItemUpdate,
};

use super::legacy;

extern "C" {
    static kSecUseAuthenticationUIFail: CFStringRef;
}

const MISSING_ENTITLEMENT: i32 = -34018;
const INTERACTION_NOT_ALLOWED: i32 = -25308;
static KEYCHAIN: Mutex<()> = Mutex::new(());

type Query = Vec<(CFString, CFType)>;

fn attribute(key: CFStringRef, value: impl TCFType) -> (CFString, CFType) {
    (
        unsafe { CFString::wrap_under_get_rule(key) },
        value.into_CFType(),
    )
}

fn query(service: &str, account: &str, protected: bool) -> Query {
    unsafe {
        let mut query = vec![
            attribute(
                kSecClass,
                CFString::wrap_under_get_rule(kSecClassGenericPassword),
            ),
            attribute(kSecAttrService, CFString::new(service)),
            attribute(kSecAttrAccount, CFString::new(account)),
        ];
        if protected {
            query.push(attribute(
                kSecUseDataProtectionKeychain,
                CFBoolean::true_value(),
            ));
        }
        query
    }
}

fn status_result(status: i32) -> Result<(), Error> {
    if status == 0 {
        Ok(())
    } else {
        Err(Error::from_code(status))
    }
}

fn write(service: &str, account: &str, secret: &str, protected: bool) -> Result<(), Error> {
    let mut attributes = query(service, account, protected);
    let value = unsafe { attribute(kSecValueData, CFData::from_buffer(secret.as_bytes())) };
    attributes.push(value.clone());
    if protected {
        let access = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
            AccessControlOptions::USER_PRESENCE.bits(),
        )?;
        attributes.push(unsafe { attribute(kSecAttrAccessControl, access) });
    }
    let attributes = CFDictionary::from_CFType_pairs(&attributes);
    let mut status = unsafe { SecItemAdd(attributes.as_concrete_TypeRef(), ptr::null_mut()) };
    if status == errSecDuplicateItem {
        let query = CFDictionary::from_CFType_pairs(&query(service, account, protected));
        let changes = CFDictionary::from_CFType_pairs(&[value]);
        status =
            unsafe { SecItemUpdate(query.as_concrete_TypeRef(), changes.as_concrete_TypeRef()) };
    }
    status_result(status)
}

fn delete(service: &str, account: &str, protected: bool) -> Result<(), Error> {
    let query = CFDictionary::from_CFType_pairs(&query(service, account, protected));
    let status = unsafe { SecItemDelete(query.as_concrete_TypeRef()) };
    if status == ITEM_NOT_FOUND {
        Ok(())
    } else {
        status_result(status)
    }
}

fn exists(service: &str, account: &str, protected: bool) -> Result<bool, Error> {
    let mut query = query(service, account, protected);
    unsafe {
        query.push(attribute(
            kSecUseAuthenticationUI,
            CFString::wrap_under_get_rule(kSecUseAuthenticationUIFail),
        ));
    }
    let query = CFDictionary::from_CFType_pairs(&query);
    match unsafe { SecItemCopyMatching(query.as_concrete_TypeRef(), ptr::null_mut()) } {
        0 | INTERACTION_NOT_ALLOWED => Ok(true),
        ITEM_NOT_FOUND => Ok(false),
        status => Err(Error::from_code(status)),
    }
}

pub fn has_secret(service: &str, account: &str) -> Result<bool, String> {
    match exists(service, account, true) {
        Ok(true) => return Ok(true),
        Ok(false) => {}
        Err(error) if error.code() == MISSING_ENTITLEMENT => {}
        Err(error) => return Err(error.to_string()),
    }
    exists(service, account, false).map_err(|error| error.to_string())
}

pub fn load_secret(service: &str, account: &str) -> Result<Option<String>, String> {
    let _guard = KEYCHAIN
        .lock()
        .map_err(|_| "Credential store lock failed")?;
    let mut options = PasswordOptions::new_generic_password(service, account);
    options.use_protected_keychain();
    let can_migrate = match generic_password(options) {
        Ok(data) => return String::from_utf8(data).map(Some).map_err(|e| e.to_string()),
        Err(error) if error.code() == ITEM_NOT_FOUND => true,
        Err(error) if error.code() == MISSING_ENTITLEMENT => false,
        Err(error) => return Err(error.to_string()),
    };
    let legacy = legacy::load_secret(service, account)?;
    if let Some(secret) = legacy.as_ref().filter(|_| can_migrate) {
        if write(service, account, secret, true).is_ok() {
            remove_legacy_copy(service, account);
        }
    }
    Ok(legacy)
}

pub fn save_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
    let _guard = KEYCHAIN
        .lock()
        .map_err(|_| "Credential store lock failed")?;
    if secret.is_empty() {
        delete(service, account, false).map_err(|error| error.to_string())?;
        return match delete(service, account, true) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == MISSING_ENTITLEMENT => Ok(()),
            Err(error) => Err(error.to_string()),
        };
    }
    match write(service, account, secret, true) {
        Ok(()) => {
            remove_legacy_copy(service, account);
            Ok(())
        }
        Err(error) if error.code() == MISSING_ENTITLEMENT => {
            write(service, account, secret, false).map_err(|error| error.to_string())
        }
        Err(error) => Err(error.to_string()),
    }
}

fn remove_legacy_copy(service: &str, account: &str) {
    if let Err(error) = delete(service, account, false) {
        log::warn!("Could not remove migrated credential from login keychain: {error}");
    }
}
