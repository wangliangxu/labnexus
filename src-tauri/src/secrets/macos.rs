use std::{ptr, sync::Mutex};

use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use security_framework::access_control::{ProtectionMode, SecAccessControl};
use security_framework::base::Error;
use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};
use security_framework::os::macos::keychain_item::SecKeychainItem;
use security_framework::passwords::{generic_password, AccessControlOptions, PasswordOptions};
use security_framework_sys::base::{
    errSecDuplicateItem, errSecItemNotFound as ITEM_NOT_FOUND, errSecParam,
};
use security_framework_sys::item::{
    kSecAttrAccessControl, kSecAttrAccount, kSecAttrService, kSecClass, kSecClassGenericPassword,
    kSecUseAuthenticationUI, kSecUseDataProtectionKeychain, kSecValueData,
};
use security_framework_sys::keychain::SecKeychainFindGenericPassword;
use security_framework_sys::keychain_item::{
    SecItemAdd, SecItemCopyMatching, SecItemDelete, SecItemUpdate, SecKeychainItemDelete,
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

fn delete_protected(service: &str, account: &str) -> Result<(), Error> {
    let query = CFDictionary::from_CFType_pairs(&query(service, account, true));
    let status = unsafe { SecItemDelete(query.as_concrete_TypeRef()) };
    if status == ITEM_NOT_FOUND {
        Ok(())
    } else {
        status_result(status)
    }
}

fn find_legacy_item(service: &str, account: &str) -> Result<Option<SecKeychainItem>, Error> {
    let keychain = SecKeychain::default_for_domain(SecPreferencesDomain::User)?;
    let mut item = ptr::null_mut();
    // Only request the item reference. Cleanup does not need to read the password.
    let status = unsafe {
        SecKeychainFindGenericPassword(
            keychain.as_CFTypeRef(),
            service.len() as u32,
            service.as_ptr().cast(),
            account.len() as u32,
            account.as_ptr().cast(),
            ptr::null_mut(),
            ptr::null_mut(),
            &mut item,
        )
    };
    match status {
        ITEM_NOT_FOUND => Ok(None),
        0 if !item.is_null() => Ok(Some(unsafe {
            SecKeychainItem::wrap_under_create_rule(item)
        })),
        0 => Err(Error::from_code(errSecParam)),
        status => Err(Error::from_code(status)),
    }
}

fn delete_legacy(service: &str, account: &str) -> Result<(), Error> {
    // The modern SecItemDelete shim can also match the data protection keychain.
    if let Some(item) = find_legacy_item(service, account)? {
        status_result(unsafe { SecKeychainItemDelete(item.as_concrete_TypeRef()) })?;
    }
    Ok(())
}

fn protected_item_exists(service: &str, account: &str) -> Result<bool, Error> {
    let mut query = query(service, account, true);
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
    match protected_item_exists(service, account) {
        Ok(true) => return Ok(true),
        Ok(false) => {}
        Err(error) if error.code() == MISSING_ENTITLEMENT => {}
        Err(error) => return Err(error.to_string()),
    }
    find_legacy_item(service, account)
        .map(|item| item.is_some())
        .map_err(|error| error.to_string())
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
        match write(service, account, secret, true) {
            Ok(()) => remove_legacy_copy(service, account),
            Err(error) if error.code() == MISSING_ENTITLEMENT => {}
            Err(error) => {
                log::warn!("Could not migrate credential to the protected keychain: {error}")
            }
        }
    }
    Ok(legacy)
}

pub fn save_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
    let _guard = KEYCHAIN
        .lock()
        .map_err(|_| "Credential store lock failed")?;
    if secret.is_empty() {
        delete_legacy(service, account).map_err(|error| error.to_string())?;
        return match delete_protected(service, account) {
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
    if let Err(error) = delete_legacy(service, account) {
        log::warn!("Could not remove migrated credential from login keychain: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires a signed macOS app with data protection keychain access"]
    fn removing_a_legacy_copy_keeps_the_protected_credential() {
        const SERVICE: &str = "com.labnexus.keychain-test";
        struct TestItem(String);
        impl Drop for TestItem {
            fn drop(&mut self) {
                let _ = delete_legacy(SERVICE, &self.0);
                let _ = delete_protected(SERVICE, &self.0);
            }
        }

        let account = TestItem(uuid::Uuid::new_v4().to_string());
        let login = SecKeychain::default_for_domain(SecPreferencesDomain::User).unwrap();
        login
            .add_generic_password(SERVICE, &account.0, b"test password")
            .unwrap();
        assert!(find_legacy_item(SERVICE, &account.0).unwrap().is_some());

        write(SERVICE, &account.0, "protected test password", true).unwrap();
        delete_legacy(SERVICE, &account.0).unwrap();

        assert!(find_legacy_item(SERVICE, &account.0).unwrap().is_none());
        assert!(protected_item_exists(SERVICE, &account.0).unwrap());
    }
}
