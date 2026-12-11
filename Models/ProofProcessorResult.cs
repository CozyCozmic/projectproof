namespace projectproof.Models
{
    public class ProofProcessorResult
    {
        public ProofFormat result { get; set; } = new();
        public string result_json { get; set; } = "";
        public long time_elapsed_ms { get; set; }
        public long input_tokens { get; set; }
        public long output_tokens { get; set; }
        public string provider { get; set; } = "";
        public string model_id { get; set; } = "";
        public decimal input_cost_per_million { get; set; }
        public decimal output_cost_per_million { get; set; }
    }
}
