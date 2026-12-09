# Makefile - host_test: desktop verification of the-rumbling's protocol core.
#
# Run on any machine with a C compiler; CI-less verification of the
# protocol core (frame building, CRC-16/CCITT-FALSE, trigger scanner).
# host_test.c #includes the firmware sources directly, so this builds the
# exact code that ships on the Pico - no copies, no stubs.
#
# Usage:
#   make            build ./host_test
#   make test       build + run
#   make clean
#
# Linux/macOS:    cc or gcc via CC, e.g. `make CC=gcc`
# Windows:        mingw32-make or `make` from Git Bash; the binary lands
#                 as host_test.exe and `./host_test` still resolves it.

CC      ?= cc
CFLAGS  ?= -O2 -std=c11 -Wall -Wextra -Wpedantic
INCLUDES = -I../../firmware/src

# Only host_test.c is compiled: it #includes ../../firmware/src/protocol.c
# and ../../firmware/src/trigger.c itself (they are pure C with no SDK
# dependencies, so this is safe and guarantees a single definition).
host_test: host_test.c
	$(CC) $(CFLAGS) $(INCLUDES) -o $@ $<

test: host_test
	./host_test

clean:
	rm -f host_test host_test.exe

.PHONY: test clean
