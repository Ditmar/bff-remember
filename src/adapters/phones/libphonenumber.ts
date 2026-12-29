// "max" is the smallest metadata that checks both kinds of phone: "min" accepts numbers of no kind, and "mobile" refuses landlines.
import { getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js/max'
import type { PhoneNumbers } from '../../application/ports.ts'

export class LibPhoneNumbers implements PhoneNumbers {
  toE164(phone: string, region: string | undefined): string | null {
    if (phone.startsWith('+')) {
      const international = parsePhoneNumberFromString(phone, { extract: false })
      return international?.isValid() ? international.number : null
    }
    const country = region?.trim().toUpperCase()
    if (!country || !isSupportedCountry(country)) return null
    const national = parsePhoneNumberFromString(phone, { defaultCountry: country, extract: false })
    // "0034…" is read as a number of Spain: without its "+", only the ones of the region are sure.
    return national?.isValid() && national.countryCallingCode === getCountryCallingCode(country) ? national.number : null
  }
}
