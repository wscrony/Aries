"""Run the bundled ARIES simulator with Streamlit Community Cloud."""

from pathlib import Path

import streamlit as st

st.set_page_config(page_title="ARIES · Recovery Simulator", layout="wide")
# Keep the Streamlit toolbar accessible above the simulator. Its timeline
# remains inside the iframe, so smaller screens get one scrolling area.
st.html("""
<style>
[data-testid="stMainBlockContainer"] {
    padding: 3.75rem 0 0;
    max-width: none;
}
iframe[title="ARIES recovery simulator"] {
    height: calc(100dvh - 3.75rem);
    display: block;
}
</style>
""")
st.iframe(
    Path(__file__).with_name("index.html"),
    height="stretch",
    alt="ARIES recovery simulator",
)
