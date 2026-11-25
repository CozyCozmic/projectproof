using PDFtoImage;
using SkiaSharp;
using projectproof.Helpers;
using projectproof.Endpoints;

namespace projectproof.Services;

public sealed class PDFPageReader
{
    public IReadOnlyList<RenderedPdfPage> Render(
        byte[] pdfBytes,
        int dpi = 150
        )
    {
        if (pdfBytes == null || pdfBytes.Length == 0)
        {
            throw new ArgumentException("PDF data is empty.", nameof(pdfBytes));
        }

        if (dpi <= 0) { throw new ArgumentOutOfRangeException(nameof(dpi)); }

        var renderedPages = new List<RenderedPdfPage>();

        //pdf stream
        using var pdfStream = new MemoryStream( pdfBytes, writable: false);

        //render pages as bitmaps
        var bitmaps = Conversion.ToImages(
            pdfStream,
            //render entire doc
            ..,
            //some dpi suggestion by chat gpt
            options: new(Dpi: dpi)
            );
        //initialize page num
        int pageNumber = 1;

        foreach (var bm in bitmaps) {
            using (bm)
            {
                using var imageStream = new MemoryStream();

                bm.Encode(
                    imageStream,
                    SKEncodedImageFormat.Png,
                    100
                );

                renderedPages.Add(new RenderedPdfPage(pageNumber, bm.Width, bm.Height, imageStream.ToArray()));
            }
            pageNumber++;
        }
        return renderedPages;
    }
        
}

public record RenderedPdfPage(
    int pageNum,
    int width,
    int height,
    byte[] pngBytes
);