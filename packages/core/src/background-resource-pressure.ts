// Leave space for live Run output, journals and ordinary saves when background
// copies and idle process launches compete on the same volume.
export const backgroundWriteReserveBytes = 512n * 1024n * 1024n
