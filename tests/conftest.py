import os

# Never drive real pumps from the test suite, even when it is run on the Pi.
os.environ["TIPSY_SIMULATE"] = "1"
