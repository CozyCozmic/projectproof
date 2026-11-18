namespace projectproof.Models
{
    public record ProofFormat
    {
        public string job { get; init; } = "";
        public string client { get; init; } = "";
        public string project { get; init; } = "";
        public string proof { get; init; } = "";

        public List<ReviewItem> mustFix { get; init; } = [];
        public List<ReviewItem> consistency { get; init; } = [];

        public List<string> clientReview { get; init; } = [];
        public List<string> coverPage { get; init; } = [];

        public string Checked { get; init; } = "";
    }

    public record ReviewItem
    {
        public string where { get; init; } = "";
        public string problem { get; init; } = "";
        public string correction { get; init; } = "";
        public string why { get; init; } = "";
        public bool confirm { get; init; } = false;
    }
}
