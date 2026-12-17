from tipsy import hardware

# Never drive real pumps from the test suite, even when it is run on the Pi.
hardware.FORCED = True
