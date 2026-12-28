"""Who made the radio of a device, from the first three bytes of its IEEE address (pure data).

From the public registry of the IEEE, 2026-12. The name is often the maker of the chip, not of the device.
"""

from __future__ import annotations

_PREFIXES = {
    "Lumi (Aqara)": (
        "18c23c 54ef44"
    ),
    "Silicon Labs": (
        "000b57 000d6f 003c84 00be44 00fd05 040d84 048727 04cd15 04e3e5 086bd7 08b95f 08ddeb 08fd52 0c2a6f "
        "0c4314 0cae5f 0ceff6 142d41 14b457 14e1c9 180df9 18690a 187a3e 18dc12 1c34f1 1cc089 20a716 241f3a "
        "244af8 24d660 286847 287681 28dba7 2c0c88 2c1165 30fb10 3410f4 3425b4 344086 348d13 38398f 385b44 "
        "385cfb 3c2ef5 403059 403802 449fda 44e2f8 4835b6 4c4553 4c5bb3 4c97a1 50325f 540f57 54dce9 54f283 "
        "58263a 583bc2 586b45 588ccf 588e81 5c0272 5c3aa2 5cc7c1 5cddcb 6083da 60a423 60b647 60b763 60d1d8 "
        "60efab 64028f 680ae2 68709e 6c5cb1 6ca042 6ce4a4 6cfd22 705464 70ac08 70c59c 70d07e 740b12 781c9d "
        "7871ba 7c31fa 7cc6b6 804b50 842712 842e14 847127 84b4db 84ba20 84fd27 880f62 881a14 88ba74 8c65a3 "
        "8c6fb9 8c73da 8c8b48 8cf681 901f09 9035ea 90395e 90ab96 90fd9f 943469 94a081 94b216 94deb8 94ec32 "
        "980c33 982ac3 983268 9c64a1 a459bf a46dd4 a49e69 a4cc37 b061eb b0c7de b0e8e8 b43522 b43a31 b48931 "
        "b4e3f9 b89734 bc026e bc33ac bc8d7e bc932a c02ced c09b9e c0b5dd c4d8c8 cc36bb cc86ec cca30c cca823 "
        "cccccc d44867 d44a85 d4fe28 d878f0 d87a3b dc8e95 e07291 e0798d e0bf0b e406bf e40a75 e456ac e4c218 "
        "e89dea e8e07e ec1bbd ec920e ecf64c f044d3 f074bf f082c0 f0fd45 f401cc f4b3b1 f84477 f8c362 fc1119 "
        "fc4d6a"
    ),
    "Texas Instruments": (
        "001237 00124b 0012d1 0012d2 001783 0017e3 0017e4 0017e5 0017e6 0017e7 0017e8 0017e9 0017ea 0017eb "
        "0017ec 00182f 001830 001831 001832 001833 001834 001ab6 0021ba 0022a5 0023d4 0024ba 0035ff 0081f9 "
        "00aafd 042322 0425e8 044707 0479b7 04a316 04e451 04ee03 080028 0804b4 08d593 0c0adf 0c1c57 0c4bee "
        "0c61cf 0cae7d 0cb2b7 0cec80 0cfee5 10082c 102eaf 10cabf 10cea9 10dba2 1442fc 147f0f 149cef 14bbcc "
        "1804ed 1814f4 182c65 184516 1862e4 1893d7 1c4593 1c6349 1cba8c 1cdf52 1ce2cc 200b16 209148 20c38f "
        "20cd39 20d778 247189 247625 247d4d 249f89 283c90 289e1e 28b5e8 28ec9a 2c6b7d 2ca774 2cab33 2cd3ad "
        "3030d0 304511 30af7e 30e283 3403de 3408e1 34105d 3414b5 341513 342af1 3468b5 3484e4 34b1f7 34c459 "
        "380b3c 384e56 3881d7 38ab41 38d269 38e2c4 3c2db7 3c7db1 3ca308 3ce002 3ce064 3ce4b0 4006a0 402e71 "
        "405fc2 407912 40984e 40bd32 40f3b0 443e8a 446b1f 448346 4488be 44c15c 44ead8 44ee14 48701e 48849d "
        "48a3bd 4c2498 4c3fd3 4cda38 50338b 5051a9 505663 506583 507224 508cb1 509893 50eeb5 50f14a 544538 "
        "544a16 546c0e 547dcd 54feeb 582b0a 587a62 5893d8 58a15f 58d15a 5c313e 5c6b32 5ca2a2 5cf821 602602 "
        "6046d4 606405 607771 609866 60b6e1 60e85b 641c10 6433db 64694e 647060 647bd4 648cbb 649b8f 649c8e "
        "649ef1 64cfd9 6823b0 684406 684749 685e1c 689e19 68c90b 68e74a 6c1aea 6c302a 6c79b8 6cb2fd 6cc374 "
        "6ceceb 7086c1 70b950 70e56e 70ff76 7402e1 742981 7446b3 746a84 74a58c 74b839 74d285 74d6ea 74daea "
        "74e182 780473 787871 78a504 78c5e5 78cd55 78db2f 78dee4 7c010a 7c3866 7c669d 7c72e7 7c8ee4 7ce269 "
        "7cec79 8030dc 806fb0 8099cf 80c41b 80f5b5 847293 847e40 8498a7 84bb26 84c692 84dd20 84eb18 8801f9 "
        "880ce0 883314 883f4a 884aea 88546b 88c255 88cfcd 8c0879 8c8b83 8cd066 9006f2 904846 9059af 907065 "
        "907bc6 909a77 90ceb8 90d7eb 90e202 942ad6 945044 948854 94a9a8 94e36d 98038a 98072d 985945 985dad "
        "987bf3 9884e3 988924 98f07b 98f487 9c1d58 a06c65 a0d91a a0e6f8 a0f6fd a406e9 a434f1 a45c25 a4b0f5 "
        "a4c34e a4d578 a4da32 a81087 a81b6a a861ec a863f2 a8e2c1 a8e77d ac1f0f ac4d16 ac9a3f aca899 b010a0 "
        "b07e11 b09122 b0b113 b0b448 b0d278 b0d5cc b4107b b452a9 b4994c b4ac9d b4bc7c b4eed4 b82227 b83df6 "
        "b8804f b894d9 b8da5e b8fffe bc0da5 bc192f bc6a29 c04a0e c06380 c0d60a c0e422 c44e5d c45746 c4619a "
        "c464e3 c4be84 c4d36a c4edba c4f312 c83e99 c8a030 c8c83f c8df84 c8fd19 cc037b cc3331 cc45a5 cc78ab "
        "cc8ce3 ccb54c ccdab5 d003eb d00790 d02eab d03761 d03972 d05fb8 d08cb5 d0b5c2 d0ff50 d4060f d43639 "
        "d494a1 d4e95e d4f513 d81bf4 d81d13 d852fa d8543a d8714d d8952f d8a98b d8b673 d8ddfd d8f02f dc1b48 "
        "dcbe04 dcdee3 dcf31c e06234 e07dea e0928f e095b3 e0c79d e0d7ba e0def2 e0e5cf e0fff1 e415f6 e4521e "
        "e45d39 e4e112 e4fa5b e8eb11 ec09c9 ec1127 ec24b8 ec9a34 ecbfd0 f010a5 f045da f05ecd f0b163 f0b5d1 "
        "f0c77f f0f8f2 f4063c f45eab f46077 f4844c f4b85e f4b898 f4e11e f4fc32 f82e0c f83002 f83331 f8369b "
        "f85548 f88a5e f8916f f8fb90 fc0f4b fc45c3 fc6947 fca89b fcdec5"
    ),
    "Telink": (
        "109a93 382228 3ccfb4 406234 4099f6 4c8237 4ca0d4 603ffb 74dc13 788b54 888225 8c3957 94ea36 a4c138 "
        "ac5c80 bc9d37 bcf212 c0a3c7 c419d1 c4224e cc7d5b ccacfe d0ab4a d80bcb d85f77"
    ),
    "Signify (Philips Hue)": (
        "001788 c42996 ecb5fa fc268c"
    ),
    "IKEA": (
        "68ec8a"
    ),
    "NXP": (
        "00158d 006037 04ced8 0c5141 10cb33 10edc8 144ff0 1c0460 208bd1 241f49 343c30 34e1d7 38b9af 400326 "
        "40eebe 44d465 4868c6 487706 4c5803 4cd4b1 50c1f0 5c6152 5ce674 60045c 685892 685edf 6886e0 78736b "
        "804c5d 84f1f7 88b9b8 940e2a 98e7d5 9c0213 9cdfb3 a8f8c9 ac3b96 ac9a22 acf932 b05246 b43d6b bcb4fd "
        "c47da8 d0b646 d0ea30 d419f6 dccd66 e05124 f4635a fc8fa4"
    ),
    "Ledvance": (
        "188af1 841826 f0d1b8"
    ),
    "Bosch Smart Home": (
        "7cacb2"
    ),
    "Heiman": (
        "0097ff"
    ),
    "Develco": (
        "0015bc"
    ),
    "Danfoss": (
        "000768"
    ),
    "Nordic Semiconductor": (
        "007230 f4ce36"
    ),
    "Legrand": (
        "000350 000474 0026ec c05f87"
    ),
    "Schneider Electric": (
        "000054 00006c 000123 000374 000417 000521 000c81 001100 001324 20443a 74f661 942e17 9c0e51 e4f58e"
    ),
}
_MAKERS = {prefix: maker for maker, prefixes in _PREFIXES.items() for prefix in prefixes.split()}


def maker_of(ieee: str) -> str | None:
    return _MAKERS.get(ieee[2:8])
