using PdfSharp.Pdf;
using PdfSharp.Pdf.IO;
using Microsoft.AspNetCore.Http;
using PdfSharp;

//combines two pdfs into one byte stream to work with queue system
namespace projectproof.Services
{
    public class PDFMerger
    {
        public static IFormFile Merge(IFormFile firstPdfFile, IFormFile secondPdfFile) {
            PdfSharpLicense.SetAgplLicense();
            try
            {
                if (firstPdfFile.ContentType != "application/pdf") {
                    throw new Exception("A file is not a PDF, please submit PDFs");
                }
                PdfDocument outputPDF = new PdfDocument();

                var firstPdfStream = firstPdfFile.OpenReadStream();
                PdfDocument firstPDF = PdfReader.Open(firstPdfStream, PdfDocumentOpenMode.Import);

                var secondPdfStream = secondPdfFile.OpenReadStream();
                PdfDocument secondPDF = PdfReader.Open(secondPdfStream, PdfDocumentOpenMode.Import);

                foreach (PdfPage page in firstPDF.Pages)
                {
                    outputPDF.AddPage(page);
                }
                foreach (PdfPage page in secondPDF.Pages)
                {
                    outputPDF.AddPage(page);
                }

                var outputPdfStream = new MemoryStream();
                outputPDF.SaveAsync(outputPdfStream);
                IFormFile file = new FormFile(
                    baseStream: outputPdfStream,
                    baseStreamOffset: 0,
                    length: outputPdfStream.Length,
                    name: "file",
                    fileName: $"{Path.GetFileName(firstPdfFile.FileName)},{Path.GetFileName(secondPdfFile.FileName)}")
                {   
                    Headers = new HeaderDictionary(),
                    ContentType = "application/pdf"
                };
                
                return file;
            }
            catch (Exception ex)
            {
                throw new Exception($"Error? Something happened?? {ex}");
            }
        }
    }
}
