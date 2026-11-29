import cv2
import os

video_path = r"C:/Users/ibsvi/.gemini/antigravity/brain/24de8dea-eef5-4e7f-b540-27526adcd939/.user_uploaded/media_1795367678027_3e9af8ab.mp4"
out_dir = r"E:/Insiderview-Desktop/scratch/video2_frames"
os.makedirs(out_dir, exist_ok=True)

cap = cv2.VideoCapture(video_path)
fps = cap.get(cv2.CAP_PROP_FPS) or 30
total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
duration = total_frames / fps
print(f"FPS: {fps}, Total frames: {total_frames}, Duration: {duration:.2f}s")

# Extract 1 frame per second
for sec in range(int(duration) + 1):
    frame_no = int(sec * fps)
    cap.set(cv2.CAP_PROP_POS_FRAMES, min(frame_no, total_frames - 1))
    ret, frame = cap.read()
    if ret:
        cv2.imwrite(os.path.join(out_dir, f"frame_{sec:02d}s.png"), frame)

cap.release()
print("Extracted frames successfully.")
