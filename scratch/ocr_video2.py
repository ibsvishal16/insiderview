import os
import cv2

# Check if pytesseract or easyocr is available
try:
    import pytesseract
    print("pytesseract available")
    for name in ["crop_top_00s.png", "crop_status_00s.png", "crop_timescale_00s.png", "crop_top_last.png", "crop_status_last.png", "crop_timescale_last.png"]:
        path = os.path.join(r"E:/Insiderview-Desktop/scratch/video2_frames", name)
        img = cv2.imread(path)
        txt = pytesseract.image_to_string(img)
        print(f"--- {name} ---")
        print(txt.strip())
except Exception as e:
    print(f"pytesseract error: {e}")
