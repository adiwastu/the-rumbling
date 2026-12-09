/*
 * usb_descriptors.c - USB descriptors for the-rumbling, following the
 * TinyUSB CDC device example pattern (examples/device/cdc_msc), trimmed to
 * a single CDC function.
 *
 * Identity (protocol.md header):
 *   VID 0x2E8A (Raspberry Pi Ltd)  PID 0x000A (PiCDC - the SDK's standard
 *   CDC PID)  product string "The Rumbling Scope".
 *
 * Why MISC/IAD class codes: CDC on USB 2.0 formally needs an Interface
 * Association Descriptor. Presenting the device with class EFh/02h/01h
 * ("misc, IAD") makes Windows, macOS and Linux all bind the standard
 * usbser/cdc_acm driver without an INF file - which is the whole point
 * of "no drivers" in the README.
 */

#include "pico/unique_id.h"
#include "tusb.h"

/* -------------------------------------------------------------------- */
/* Device descriptor                                                     */
/* -------------------------------------------------------------------- */

#define USB_VID         0x2E8Au /* Raspberry Pi Ltd                        */
#define USB_PID         0x000Au /* PiCDC: the SDK's standard CDC PID       */
#define USB_BCD_VERSION 0x0100u /* our release 1.0                          */

/* String descriptor indices (index 0 is the special LANGID entry). */
#define USB_STRING_LANGID    0u
#define USB_STRING_MANUFACTURER 1u
#define USB_STRING_PRODUCT      2u
#define USB_STRING_SERIAL       3u
#define USB_STRING_COUNT_MAX    4u

static const tusb_desc_device_t desc_device = {
    .bLength            = sizeof(tusb_desc_device_t),
    .bDescriptorType    = TUSB_DESC_DEVICE,
    .bcdUSB             = 0x0200, /* USB 2.0: no BOS descriptor needed  */
    .bDeviceClass       = TUSB_CLASS_MISC,  /* 0xEF                     */
    .bDeviceSubClass    = 0x02,   /* common: IAD-based composite        */
    .bDeviceProtocol    = 0x01,   /* iAD (interface association)        */
    .bMaxPacketSize0    = CFG_TUD_ENDPOINT0_SIZE, /* 64 at full speed  */
    .idVendor           = USB_VID,
    .idProduct          = USB_PID,
    .bcdDevice          = USB_BCD_VERSION,
    .iManufacturer      = USB_STRING_MANUFACTURER,
    .iProduct           = USB_STRING_PRODUCT,
    .iSerialNumber      = USB_STRING_SERIAL, /* per-board unique id     */
    .bNumConfigurations = 1
};

/* -------------------------------------------------------------------- */
/* Configuration descriptor: one CDC function                            */
/* -------------------------------------------------------------------- */

enum {
    ITF_NUM_CDC = 0,      /* control/notification interface (class CDC) */
    ITF_NUM_CDC_DATA,     /* data interface (class CDC data)            */
    ITF_NUM_TOTAL
};

#define CONFIG_TOTAL_LEN (TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN)

/* Endpoint layout (protocol.md / brief):
 *   0x81 - CDC notification IN   (interrupt, 8 bytes - tiny, mandatory)
 *   0x02 - CDC data OUT          (bulk, 64 bytes: host -> device)
 *   0x82 - CDC data IN           (bulk, 64 bytes: device -> host)
 * OUT/IN must share the endpoint number (2/2) to form a CDC data pair. */
#define EPNUM_CDC_NOTIF 0x81
#define EPNUM_CDC_OUT   0x02
#define EPNUM_CDC_IN    0x82

static const uint8_t desc_fs_configuration[] = {
    /* One configuration, 2 interfaces, bus-powered, 100 mA. The macro
     * sets the bus-powered bit (D7) itself; 100 -> 50 units of 2 mA. */
    TUD_CONFIG_DESCRIPTOR(1, ITF_NUM_TOTAL, 0, CONFIG_TOTAL_LEN, 0x00, 100),

    /* CDC ACM: notification EP, then the bulk data pair. All the CDC/ACM
     * functional descriptors (call management, ACM caps, union) live
     * inside this one macro - there is nothing hand-rolled to get wrong. */
    TUD_CDC_DESCRIPTOR(ITF_NUM_CDC, 0, EPNUM_CDC_NOTIF, 8,
                       EPNUM_CDC_OUT, EPNUM_CDC_IN, 64),
};

/* -------------------------------------------------------------------- */
/* String descriptors                                                    */
/* -------------------------------------------------------------------- */

/* USB strings are UTF-16LE, so ASCII characters are widened on the fly.
 * Serial numbers on scopes matter (two boards on one PC), so we expose
 * the flash unique id (16 hex chars) rather than a fixed string. */
static char serial_str[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1]; /* 16+NUL */

static const char *const string_desc_arr[] = {
    [USB_STRING_MANUFACTURER] = "the-rumbling",       /* org/product line  */
    [USB_STRING_PRODUCT]      = "The Rumbling Scope", /* OS picker name    */
    [USB_STRING_SERIAL]       = serial_str,           /* filled at boot    */
};
/* (index arithmetic: entry i of string_desc_arr is USB string index i+1) */

/* Working buffer for the UTF-16 string descriptor being returned.
 * 32 UTF-16 chars max + header word; our strings are far shorter. */
static uint16_t desc_string_buf[32];

/* -------------------------------------------------------------------- */
/* TinyUSB callbacks (the stack pulls descriptors through these)         */
/* -------------------------------------------------------------------- */

uint8_t const *tud_descriptor_device_cb(void)
{
    return (uint8_t const *)&desc_device;
}

uint8_t const *tud_descriptor_configuration_cb(uint8_t index)
{
    /* We have exactly one configuration; TinyUSB asks for it with the
     * 0-based index 0 and handles OS-level configuration selection. */
    (void)index;
    return desc_fs_configuration;
}

uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid)
{
    (void)langid; /* we only offer English (0x0409), see index 0 below */

    static bool serial_filled = false;
    if (!serial_filled) {
        /* First call is a fine time to read the flash unique id: done
         * once, statically stored, no per-transfer cost. */
        pico_get_unique_board_id_string(serial_str, sizeof(serial_str));
        serial_filled = true;
    }

    uint8_t char_count;

    if (index == USB_STRING_LANGID) {
        /* Descriptor 0: supported LANGIDs. One: US English. */
        desc_string_buf[1] = 0x0409;
        char_count = 1;
    } else {
        if (index >= USB_STRING_COUNT_MAX) {
            return NULL; /* unknown index: stack sends a proper error  */
        }

        const char *s = string_desc_arr[index - 1];
        if (s == NULL) {
            return NULL;
        }

        char_count = 0;
        while (s[char_count] != '\0' && char_count < 31) {
            /* Widen ASCII to UTF-16LE - our strings are pure ASCII. */
            desc_string_buf[1 + char_count] = (uint16_t)(unsigned char)s[char_count];
            char_count++;
        }
    }

    /* First word of a string descriptor = (size in bytes) | (type<<8). */
    desc_string_buf[0] = (uint16_t)((uint16_t)((uint8_t)(2 * char_count + 2))
                                    | (uint16_t)((uint16_t)TUSB_DESC_STRING << 8));

    return desc_string_buf;
}
