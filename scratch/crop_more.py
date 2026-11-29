import cv2

img0 = cv2.imread(r"E:/Insiderview-Desktop/scratch/video2_frames/frame_00s.png")
img_last = cv2.imread(r"E:/Insiderview-Desktop/scratch/video2_frames/frame_15s.png")

# Let's crop the OHLC header in the top toolbar:
# In the workspace, the OhlcHeader is below the top toolbar or in the top-left of the chart canvas!
# Let's crop y: 70 to 140, x: 0 to 800
cv2.imwrite(r"E:/Insiderview-Desktop/scratch/video2_frames/ohlc_header_00s.png", img0[70:150, 0:900])
cv2.imwrite(r"E:/Insiderview-Desktop/scratch/video2_frames/ohlc_header_15s.png", img_last[70:150, 0:900])

# Also let's crop the full right side of chart for both frames:
h, w, _ = img0.shape
cv2.imwrite(r"E:/Insiderview-Desktop/scratch/video2_frames/chart_right_00s.png", img0[70:h-40, w-500:w])
cv2.imwrite(r"E:/Insiderview-Desktop/scratch/video2_frames/chart_right_15s.png", img_last[70:h-40, w-500:w])
